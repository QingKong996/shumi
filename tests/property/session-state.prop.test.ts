import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { SessionSettings, ShumiEvent, ToolFileDiff } from '../../src/core/protocol'
import {
  applySessionEvents,
  buildSessionView,
  extractReasoningHeadline
} from '../../src/core/session-state'
import { groupChatItems, groupChatTurns } from '../../src/web/lib/chat-groups'

const initialSettings: SessionSettings = {
  model: 'base-model',
  effort: 'low',
  values: { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
}

describe('Session state properties (fast-check)', () => {
  it('delta chunking invariance: splitting text/reasoning into arbitrary deltas yields exact concatenation', () => {
    fc.assert(
      fc.property(
        fc.array(fc.string({ minLength: 1, maxLength: 30 }), { minLength: 1, maxLength: 25 }),
        fc.constantFrom<'text' | 'reasoning'>('text', 'reasoning'),
        (chunks, channel) => {
          const events: ShumiEvent[] = [
            {
              id: 'start',
              sessionId: 's',
              seq: 1,
              timestamp: 1,
              payload: { type: 'message.started', messageId: 'm1', role: 'assistant' }
            },
            ...chunks.map<ShumiEvent>((delta, idx) => ({
              id: `d-${idx}`,
              sessionId: 's',
              seq: idx + 2,
              timestamp: idx + 2,
              payload: { type: 'message.delta', messageId: 'm1', channel, delta }
            }))
          ]

          const view = buildSessionView([], events, initialSettings)
          expect(view.items).toHaveLength(1)
          const item = view.items[0]
          expect(item.kind).toBe('message')
          if (item.kind === 'message') {
            if (channel === 'text') {
              expect(item.text).toBe(chunks.join(''))
              expect(item.reasoning).toBe('')
            } else {
              expect(item.reasoning).toBe(chunks.join(''))
              expect(item.text).toBe('')
            }
          }
        }
      )
    )
  })

  it('incremental applySessionEvents homomorphism: splitting any event stream at k equals single-shot buildSessionView', () => {
    const payloadArb = fc.oneof(
      fc.record({
        type: fc.constant<'turn.started'>('turn.started'),
        turnId: fc.constantFrom('t1', 't2')
      }),
      fc.record({
        type: fc.constant<'turn.completed'>('turn.completed'),
        turnId: fc.constantFrom('t1', 't2'),
        status: fc.constantFrom<'completed' | 'cancelled' | 'failed'>(
          'completed',
          'cancelled',
          'failed'
        )
      }),
      fc.record({
        type: fc.constant<'message.started'>('message.started'),
        messageId: fc.constantFrom('m1', 'm2'),
        role: fc.constantFrom<'user' | 'assistant'>('user', 'assistant')
      }),
      fc.record({
        type: fc.constant<'message.delta'>('message.delta'),
        messageId: fc.constantFrom('m1', 'm2'),
        channel: fc.constantFrom<'text' | 'reasoning'>('text', 'reasoning'),
        delta: fc.string({ minLength: 1, maxLength: 12 })
      }),
      fc.record({
        type: fc.constant<'tool.started'>('tool.started'),
        tool: fc.record({
          id: fc.constantFrom('tool1', 'tool2'),
          kind: fc.constant<'command'>('command'),
          title: fc.constant('echo'),
          status: fc.constant<'running'>('running'),
          detail: fc.constant({ kind: 'command' as const, command: 'echo', output: '' })
        })
      }),
      fc.record({
        type: fc.constant<'tool.completed'>('tool.completed'),
        tool: fc.record({
          id: fc.constantFrom('tool1', 'tool2'),
          kind: fc.constant<'command'>('command'),
          title: fc.constant('echo'),
          status: fc.constantFrom<'completed' | 'failed'>('completed', 'failed'),
          detail: fc.constant({ kind: 'command' as const, command: 'echo', output: 'ok' })
        })
      }),
      fc.record({
        type: fc.constant<'activity.updated'>('activity.updated'),
        activity: fc.option(
          fc.record({
            kind: fc.constantFrom<'thinking' | 'tool' | 'responding'>(
              'thinking',
              'tool',
              'responding'
            ),
            label: fc.option(fc.string({ minLength: 1, maxLength: 16 }), { nil: null })
          }),
          { nil: null }
        )
      }),
      fc.record({
        type: fc.constant<'usage.updated'>('usage.updated'),
        usage: fc.record({
          totalTokens: fc.integer({ min: 0, max: 10_000 }),
          contextWindow: fc.constant(100_000)
        })
      })
    )

    fc.assert(
      fc.property(
        fc.array(payloadArb, { minLength: 0, maxLength: 30 }),
        fc.integer({ min: 0, max: 30 }),
        (payloads, rawSplit) => {
          const events: ShumiEvent[] = payloads.map((payload, idx) => ({
            id: `e-${idx}`,
            sessionId: 's1',
            seq: idx + 1,
            timestamp: 1000 + idx,
            payload
          }))
          const split = Math.min(rawSplit, events.length)

          const singleShot = buildSessionView([], events, initialSettings)
          const firstHalf = buildSessionView([], events.slice(0, split), initialSettings)
          const incremental = applySessionEvents(firstHalf, events.slice(split))

          expect(incremental).toEqual(singleShot)
        }
      )
    )
  })

  it('tool lifecycle invariant: repeated updates for the same tool id never duplicate items', () => {
    const toolOpArb = fc.record({
      eventType: fc.constantFrom<'tool.started' | 'tool.updated' | 'tool.completed'>(
        'tool.started',
        'tool.updated',
        'tool.completed'
      ),
      id: fc.constantFrom('t1', 't2', 't3', 't4'),
      status: fc.constantFrom<'running' | 'completed' | 'failed' | 'cancelled'>(
        'running',
        'completed',
        'failed',
        'cancelled'
      ),
      output: fc.string({ maxLength: 20 })
    })

    fc.assert(
      fc.property(fc.array(toolOpArb, { minLength: 1, maxLength: 35 }), (ops) => {
        const expectedLastStatus = new Map<string, string>()
        const events: ShumiEvent[] = ops.map((op, idx) => {
          expectedLastStatus.set(op.id, op.status)
          return {
            id: `e-${idx}`,
            sessionId: 's',
            seq: idx + 1,
            timestamp: idx + 1,
            payload: {
              type: op.eventType,
              tool: {
                id: op.id,
                kind: 'command',
                title: op.id,
                status: op.status,
                detail: { kind: 'command', command: op.id, output: op.output }
              }
            }
          }
        })

        const view = buildSessionView([], events, initialSettings)
        const toolItems = view.items.filter((item) => item.kind === 'tool')
        const ids = toolItems.map((item) => item.id)

        expect(new Set(ids).size).toBe(ids.length)
        expect(ids.length).toBe(expectedLastStatus.size)
        for (const item of toolItems) {
          expect(item.tool.status).toBe(expectedLastStatus.get(item.id))
        }
      })
    )
  })

  it('prompt request invariant: pendingRequests equals exactly currently open and unclosed request ids', () => {
    const opArb = fc.record({
      kind: fc.constantFrom<'open' | 'close'>('open', 'close'),
      requestId: fc.constantFrom('r1', 'r2', 'r3', 'r4', 'r5')
    })

    fc.assert(
      fc.property(fc.array(opArb, { minLength: 0, maxLength: 40 }), (ops) => {
        const expectedOpen = new Set<string>()
        const events: ShumiEvent[] = ops.map((op, idx) => {
          if (op.kind === 'open') {
            expectedOpen.add(op.requestId)
            return {
              id: `e-${idx}`,
              sessionId: 's',
              seq: idx + 1,
              timestamp: idx + 1,
              payload: {
                type: 'request.opened',
                requestId: op.requestId,
                kind: 'approval',
                title: `Req ${op.requestId}`,
                detail: null,
                questions: []
              }
            }
          }
          expectedOpen.delete(op.requestId)
          return {
            id: `e-${idx}`,
            sessionId: 's',
            seq: idx + 1,
            timestamp: idx + 1,
            payload: {
              type: 'request.closed',
              requestId: op.requestId,
              outcome: 'answered'
            }
          }
        })

        const view = buildSessionView([], events, initialSettings)
        const actualIds = view.pendingRequests.map((r) => r.requestId)
        expect(new Set(actualIds)).toEqual(expectedOpen)
        expect(actualIds.length).toBe(expectedOpen.size)
      })
    )
  })

  it('settings last-write-wins invariant and no shared mutation', () => {
    const settingsArb: fc.Arbitrary<SessionSettings> = fc.record({
      model: fc.option(fc.string({ minLength: 1, maxLength: 20 }), { nil: null }),
      effort: fc.option(fc.constantFrom('low', 'medium', 'high'), { nil: null }),
      values: fc.dictionary(
        fc.constantFrom('approvalPolicy', 'sandbox'),
        fc.option(fc.string({ minLength: 1, maxLength: 15 }), { nil: null })
      )
    })

    fc.assert(
      fc.property(fc.array(settingsArb, { minLength: 0, maxLength: 15 }), (sequence) => {
        const events: ShumiEvent[] = sequence.map((settings, idx) => ({
          id: `s-${idx}`,
          sessionId: 's',
          seq: idx + 1,
          timestamp: idx + 1,
          payload: { type: 'session.settings', settings }
        }))

        const view = buildSessionView([], events, initialSettings)
        const expected = sequence.length > 0 ? sequence[sequence.length - 1] : initialSettings
        expect(view.settings).toEqual(expected)
        expect(view.settings).not.toBe(expected)
      })
    )
  })

  it('groupChatItems and groupChatTurns conserve user messages, tools, final replies, and diff totals', () => {
    const diffFileArb: fc.Arbitrary<ToolFileDiff> = fc.record({
      path: fc.constantFrom('src/a.ts', 'src/b.ts', 'src/c.ts'),
      oldPath: fc.constant(null),
      changeKind: fc.constantFrom<'added' | 'edited' | 'deleted'>('added', 'edited', 'deleted'),
      added: fc.integer({ min: 0, max: 20 }),
      removed: fc.integer({ min: 0, max: 20 }),
      lineNumbersKnown: fc.constant(true),
      truncated: fc.constant(false),
      lines: fc.constant([])
    })

    const turnArb = fc.record({
      userId: fc.uuid(),
      userText: fc.string({ minLength: 1, maxLength: 15 }),
      files: fc.array(diffFileArb, { minLength: 0, maxLength: 4 }),
      replyText: fc.option(fc.string({ minLength: 1, maxLength: 15 }), { nil: null }),
      trailingTool: fc.boolean()
    })

    fc.assert(
      fc.property(fc.array(turnArb, { minLength: 1, maxLength: 8 }), (specTurns) => {
        const history = specTurns.flatMap((turn, idx) => {
          const list = [
            {
              type: 'message' as const,
              id: turn.userId,
              role: 'user' as const,
              content: [{ type: 'text' as const, text: turn.userText }]
            },
            ...(turn.files.length > 0
              ? [
                  {
                    type: 'tool' as const,
                    tool: {
                      id: `fc-${idx}`,
                      kind: 'file_change' as const,
                      title: 'Edit',
                      status: 'completed' as const,
                      detail: { kind: 'file_change' as const, files: turn.files }
                    }
                  }
                ]
              : []),
            ...(turn.replyText
              ? [
                  {
                    type: 'message' as const,
                    id: `a-${idx}`,
                    role: 'assistant' as const,
                    content: [{ type: 'text' as const, text: turn.replyText }]
                  }
                ]
              : []),
            ...(turn.trailingTool
              ? [
                  {
                    type: 'tool' as const,
                    tool: {
                      id: `cmd-${idx}`,
                      kind: 'command' as const,
                      title: 'echo ok',
                      status: 'completed' as const,
                      detail: { kind: 'command' as const, command: 'echo ok', output: 'ok' }
                    }
                  }
                ]
              : [])
          ]
          return list
        })

        const view = buildSessionView(history, [], initialSettings)
        const blocks = groupChatItems(view.items)
        const turns = groupChatTurns(view.items, { status: 'idle' })

        const expectedTools = history.filter((entry) => entry.type === 'tool').length
        const groupedTools = blocks
          .filter((b) => b.kind === 'process')
          .reduce((sum, b) => sum + b.entries.filter((e) => e.kind === 'tool').length, 0)
        expect(groupedTools).toBe(expectedTools)

        expect(turns).toHaveLength(specTurns.length)
        for (let i = 0; i < specTurns.length; i += 1) {
          const spec = specTurns[i]
          const actual = turns[i]
          expect(actual.finalMessage?.text ?? null).toBe(spec.replyText)
          const sumAdded = actual.changedFiles.reduce((s, f) => s + f.added, 0)
          const sumRemoved = actual.changedFiles.reduce((s, f) => s + f.removed, 0)
          expect(actual.totalAdded).toBe(sumAdded)
          expect(actual.totalRemoved).toBe(sumRemoved)
          expect(actual.totalAdded).toBe(spec.files.reduce((s, f) => s + f.added, 0))
          expect(actual.totalRemoved).toBe(spec.files.reduce((s, f) => s + f.removed, 0))
          const uniquePaths = new Set(actual.changedFiles.map((f) => f.path))
          expect(uniquePaths.size).toBe(actual.changedFiles.length)
        }
      })
    )
  })

  it('extractReasoningHeadline extracts closed bold titles and rejects unclosed or blank markers', () => {
    const titleArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _-]{0,30}[A-Za-z0-9]$/)
    const bodyArb = fc.string({ maxLength: 40 })

    fc.assert(
      fc.property(titleArb, bodyArb, (title, body) => {
        expect(extractReasoningHeadline(`**${title}**\n${body}`)).toBe(title.trim())
        expect(extractReasoningHeadline(`**${title}`)).toBeNull()
        expect(extractReasoningHeadline('**   **\n' + body)).toBeNull()
      })
    )
  })
})
