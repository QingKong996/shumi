import { PassThrough } from 'node:stream'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import type { ShumiEvent, ShumiEventPayload } from '../../src/core/protocol'
import { buildSessionView } from '../../src/core/session-state'
import {
  formatPiModelId,
  getPiModelThinkingLevels,
  parsePiModelId
} from '../../src/adapters/pi/protocol-helpers'
import { createPiStreamTransport, type PiJsonRecord } from '../../src/adapters/pi/rpc-transport'
import { PiStreamTracker } from '../../src/adapters/pi/session-stream'
import { historyFromPiMessages, normalizePiTool } from '../../src/adapters/pi/tool-normalizer'

describe('Pi protocol, framing, diff & stream properties (fast-check)', () => {
  it('round-trips arbitrary provider/modelId pairs losslessly and rejects slashless ids', () => {
    const providerArb = fc.stringMatching(/^[a-z0-9][a-z0-9._-]{0,16}$/)
    const modelArb = fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,32}$/)

    fc.assert(
      fc.property(providerArb, modelArb, (provider, modelId) => {
        const composite = formatPiModelId(provider, modelId)
        expect(parsePiModelId(composite)).toEqual({ provider, modelId })
      })
    )

    fc.assert(
      fc.property(
        fc.string({ maxLength: 24 }).filter((s) => !s.includes('/')),
        (noSlash) => {
          expect(parsePiModelId(noSlash)).toBeNull()
        }
      )
    )
  })

  it('derives deduplicated thinking levels honoring reasoning flag and thinkingLevelMap', () => {
    const mapValueArb = fc.option(
      fc.constantFrom('minimal', 'low', 'medium', 'high', 'xhigh', 'max'),
      { nil: null }
    )
    const modelArb = fc.record({
      reasoning: fc.boolean(),
      thinkingLevelMap: fc.option(
        fc.record(
          {
            minimal: mapValueArb,
            low: mapValueArb,
            medium: mapValueArb,
            high: mapValueArb,
            xhigh: mapValueArb,
            max: mapValueArb
          },
          { requiredKeys: [] }
        ),
        { nil: undefined }
      )
    })

    fc.assert(
      fc.property(modelArb, (model) => {
        const levels = getPiModelThinkingLevels(model)
        expect(new Set(levels).size).toBe(levels.length)
        if (!model.reasoning) {
          expect(levels).toEqual(['off'])
          return
        }
        expect(levels[0]).toBe('off')
        for (const key of ['minimal', 'low', 'medium', 'high'] as const) {
          expect(levels.includes(key)).toBe(model.thinkingLevelMap?.[key] !== null)
        }
        for (const key of ['xhigh', 'max'] as const) {
          const mapped = model.thinkingLevelMap?.[key]
          expect(levels.includes(key)).toBe(mapped !== undefined && mapped !== null)
        }
      })
    )
  })

  it('reassembles arbitrary LF/CRLF JSONL streams split at arbitrary byte offsets including U+2028/U+2029', async () => {
    const textArb = fc.string({ maxLength: 60 }).map((s) => `${s}\u2028mid\u2029tail`)
    const recordsArb = fc.array(
      fc.record({
        type: fc.constantFrom('message_update', 'agent_settled', 'diagnostic'),
        text: textArb
      }),
      { minLength: 1, maxLength: 6 }
    )

    await fc.assert(
      fc.asyncProperty(
        recordsArb,
        fc.constantFrom('\n', '\r\n'),
        fc.array(fc.integer({ min: 1, max: 23 }), { minLength: 1, maxLength: 12 }),
        async (items, sep, chunkSizes) => {
          const stdin = new PassThrough()
          const stdout = new PassThrough()
          const transport = createPiStreamTransport({ stdin, stdout })
          const received: PiJsonRecord[] = []
          transport.onRecord((rec) => received.push(rec))

          const wire = Buffer.from(
            items.map((item) => JSON.stringify(item)).join(sep) + sep,
            'utf8'
          )
          let offset = 0
          let idx = 0
          while (offset < wire.length) {
            const step = chunkSizes[idx % chunkSizes.length]
            stdout.write(wire.subarray(offset, offset + step))
            offset += step
            idx += 1
          }
          stdout.end()
          await new Promise((r) => setTimeout(r, 0))

          expect(received).toEqual(items)
          await transport.close()
        }
      ),
      { numRuns: 50 }
    )
  })

  it('counts added and removed lines accurately for arbitrary Pi edit patches and write files', () => {
    const diffLineArb = fc.record({
      kind: fc.constantFrom<'add' | 'del' | 'context'>('add', 'del', 'context'),
      text: fc.stringMatching(/^[a-zA-Z0-9_();.= ]{0,24}$/)
    })

    fc.assert(
      fc.property(fc.array(diffLineArb, { minLength: 1, maxLength: 20 }), (diffLines) => {
        const expectedAdded = diffLines.filter((l) => l.kind === 'add').length
        const expectedRemoved = diffLines.filter((l) => l.kind === 'del').length
        const oldCount = diffLines.filter((l) => l.kind !== 'add').length
        const newCount = diffLines.filter((l) => l.kind !== 'del').length
        const body = diffLines
          .map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`)
          .join('\n')
        const patch = `--- a/src/f.ts\n+++ b/src/f.ts\n@@ -1,${oldCount} +1,${newCount} @@\n${body}\n`

        const editTool = normalizePiTool({
          id: 'e-prop',
          toolName: 'edit',
          args: { path: 'src/f.ts' },
          status: 'completed',
          result: { details: { patch } }
        })
        expect(editTool.detail.kind).toBe('file_change')
        if (editTool.detail.kind === 'file_change') {
          expect(editTool.detail.files[0]?.added).toBe(expectedAdded)
          expect(editTool.detail.files[0]?.removed).toBe(expectedRemoved)
        }
      })
    )

    fc.assert(
      fc.property(
        fc.array(fc.stringMatching(/^[a-zA-Z0-9_ ]{0,24}$/), { minLength: 1, maxLength: 18 }),
        (lines) => {
          const writeTool = normalizePiTool({
            id: 'w-prop',
            toolName: 'write',
            args: { path: 'src/w.ts', content: `${lines.join('\n')}\n` },
            status: 'completed'
          })
          expect(writeTool.detail.kind).toBe('file_change')
          if (writeTool.detail.kind === 'file_change') {
            expect(writeTool.detail.files[0]?.added).toBe(lines.length)
            expect(writeTool.detail.files[0]?.removed).toBe(0)
          }
        }
      )
    )
  })

  it('pairs out-of-order Pi toolCalls and toolResults preserving status and output', () => {
    const callArb = fc.record({
      id: fc.stringMatching(/^call_[a-z0-9]{1,8}$/),
      output: fc.stringMatching(/^[a-zA-Z0-9 _.-]{1,24}$/),
      isError: fc.boolean()
    })

    fc.assert(
      fc.property(
        fc.uniqueArray(callArb, { selector: (c) => c.id, minLength: 1, maxLength: 6 }),
        (calls) => {
          const reversedResults = [...calls].reverse().map((c) => ({
            role: 'toolResult',
            toolCallId: c.id,
            toolName: 'bash',
            content: [{ type: 'text', text: c.output }],
            isError: c.isError,
            timestamp: 20
          }))

          const history = historyFromPiMessages([
            {
              role: 'assistant',
              content: calls.map((c) => ({
                type: 'toolCall',
                id: c.id,
                name: 'bash',
                arguments: { command: `echo ${c.id}` }
              })),
              timestamp: 10
            },
            ...reversedResults
          ])

          expect(history).toHaveLength(calls.length)
          for (let i = 0; i < calls.length; i += 1) {
            const entry = history[i]
            expect(entry.type).toBe('tool')
            if (entry.type === 'tool') {
              expect(entry.tool.id).toBe(calls[i].id)
              expect(entry.tool.status).toBe(calls[i].isError ? 'failed' : 'completed')
              if (entry.tool.detail.kind === 'command') {
                expect(entry.tool.detail.output).toBe(calls[i].output)
              }
            }
          }
        }
      )
    )
  })

  it('converges arbitrary PiStreamTracker delta and tool streams to settled SessionViewState', () => {
    const chunkArb = fc.stringMatching(/^[a-zA-Z0-9 .,_-]{1,20}$/)
    const toolArb = fc.record({
      id: fc.stringMatching(/^t[0-9]{1,4}$/),
      cmd: fc.stringMatching(/^[a-z]{1,8}$/)
    })

    fc.assert(
      fc.property(
        fc.array(chunkArb, { minLength: 1, maxLength: 6 }),
        fc.array(chunkArb, { minLength: 1, maxLength: 6 }),
        fc.uniqueArray(toolArb, { selector: (t) => t.id, maxLength: 4 }),
        fc.constantFrom<'completed' | 'failed' | 'cancelled'>('completed', 'failed', 'cancelled'),
        (thinkingChunks, textChunks, tools, closeStatus) => {
          const payloads: ShumiEventPayload[] = []
          const tracker = new PiStreamTracker((p) => payloads.push(p))

          tracker.handleMessageStart({ role: 'assistant' })
          tracker.handleMessageUpdate({ assistantMessageEvent: { type: 'thinking_start' } })
          for (const delta of thinkingChunks) {
            tracker.handleMessageUpdate({
              assistantMessageEvent: { type: 'thinking_delta', delta }
            })
          }
          tracker.handleMessageUpdate({ assistantMessageEvent: { type: 'thinking_end' } })

          for (const t of tools) {
            tracker.handleToolStart({
              toolCallId: t.id,
              toolName: 'bash',
              args: { command: t.cmd }
            })
          }

          tracker.handleMessageUpdate({ assistantMessageEvent: { type: 'text_start' } })
          for (const delta of textChunks) {
            tracker.handleMessageUpdate({
              assistantMessageEvent: { type: 'text_delta', delta }
            })
          }
          tracker.closeRemaining(closeStatus)

          const events: ShumiEvent[] = payloads.map((payload, idx) => ({
            id: `ev-${idx}`,
            sessionId: 's1',
            seq: idx + 1,
            timestamp: 1000 + idx,
            payload
          }))
          const view = buildSessionView([], events, { model: null, effort: null, values: {} })

          const msg = view.items.find((item) => item.kind === 'message')
          expect(msg?.kind).toBe('message')
          if (msg?.kind === 'message') {
            expect(msg.reasoning).toBe(thinkingChunks.join(''))
            expect(msg.text).toBe(textChunks.join(''))
            expect(msg.streaming).toBe(false)
          }

          const toolItems = view.items.filter((item) => item.kind === 'tool')
          expect(toolItems).toHaveLength(tools.length)
          for (const item of toolItems) {
            expect(item.tool.status).toBe(closeStatus)
          }
        }
      )
    )
  })
})
