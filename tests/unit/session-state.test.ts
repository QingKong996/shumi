import { describe, expect, it } from 'vitest'

import type { SessionSettings, ShumiEvent, ToolCallData } from '../../src/core/protocol'
import { applySessionEvents, buildSessionView } from '../../src/core/session-state'
import {
  nextFollowingEnd,
  readerGestureLeavesEnd,
  shouldShowJumpToLatest
} from '../../src/web/lib/autoscroll'
import {
  extractReasoningHeadline,
  groupChatItems,
  groupChatTurns,
  summarizeProcessEntries
} from '../../src/web/lib/chat-groups'
import { basenamePath, formatRelativeTime } from '../../src/web/lib/utils'

const settings: SessionSettings = {
  model: 'gpt-5.4',
  effort: 'medium',
  values: { approvalPolicy: 'on-request', sandbox: 'workspace-write' }
}

const sampleTool = (status: ToolCallData['status'], output = ''): ToolCallData => ({
  id: 'c1',
  kind: 'command',
  title: 'ls',
  status,
  detail: { kind: 'command', command: 'ls', output }
})

describe('buildSessionView and groupChatItems', () => {
  it('merges history, deltas, tool updates, prompts, usage, diagnostics, and groups process blocks', () => {
    const events: ShumiEvent[] = [
      {
        id: 'e1',
        sessionId: 's1',
        seq: 1,
        timestamp: 10,
        payload: { type: 'turn.started', turnId: 't1' }
      },
      {
        id: 'e2',
        sessionId: 's1',
        seq: 2,
        timestamp: 11,
        payload: { type: 'message.started', messageId: 'm2', role: 'assistant' }
      },
      {
        id: 'e3',
        sessionId: 's1',
        seq: 3,
        timestamp: 12,
        payload: { type: 'message.delta', messageId: 'm2', channel: 'reasoning', delta: 'think ' }
      },
      {
        id: 'e4',
        sessionId: 's1',
        seq: 4,
        timestamp: 13,
        payload: { type: 'tool.started', tool: sampleTool('running') }
      },
      {
        id: 'e5',
        sessionId: 's1',
        seq: 5,
        timestamp: 14,
        payload: { type: 'tool.updated', tool: sampleTool('running', 'a.ts\n') }
      },
      {
        id: 'e6',
        sessionId: 's1',
        seq: 6,
        timestamp: 15,
        payload: { type: 'tool.completed', tool: sampleTool('completed', 'a.ts\nb.ts') }
      },
      {
        id: 'e7',
        sessionId: 's1',
        seq: 7,
        timestamp: 16,
        payload: {
          type: 'message.completed',
          messageId: 'm2',
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'think done' },
            { type: 'text', text: 'final answer' }
          ]
        }
      },
      {
        id: 'e8',
        sessionId: 's1',
        seq: 8,
        timestamp: 17,
        payload: { type: 'usage.updated', usage: { totalTokens: 120, contextWindow: 1000 } }
      },
      {
        id: 'e9',
        sessionId: 's1',
        seq: 9,
        timestamp: 18,
        payload: { type: 'diagnostic', level: 'warning', message: 'rate limit near' }
      },
      {
        id: 'e10',
        sessionId: 's1',
        seq: 10,
        timestamp: 19,
        payload: { type: 'turn.completed', turnId: 't1', status: 'failed', message: 'aborted' }
      }
    ]

    const view = buildSessionView(
      [
        {
          type: 'message',
          id: 'm1',
          role: 'user',
          content: [{ type: 'text', text: 'hello' }]
        }
      ],
      events,
      settings
    )

    expect(view.status).toBe('idle')
    expect(view.usage).toEqual({ totalTokens: 120, contextWindow: 1000 })
    expect(view.items).toHaveLength(5)

    const blocks = groupChatItems(view.items)
    expect(blocks.map((b) => b.kind)).toEqual([
      'message',
      'process',
      'message',
      'process',
      'notice',
      'notice'
    ])
  })

  it('merges adjacent reasoning-only message and tool items into one process group', () => {
    const view = buildSessionView(
      [
        {
          type: 'message',
          id: 'r1',
          role: 'assistant',
          content: [{ type: 'reasoning', text: 'analyzing' }]
        },
        {
          type: 'tool',
          tool: {
            id: 't1',
            kind: 'command',
            title: 'pwd',
            status: 'completed',
            detail: { kind: 'command', command: 'pwd', output: '/repo' }
          }
        },
        {
          type: 'message',
          id: 'a1',
          role: 'assistant',
          content: [{ type: 'text', text: 'All good' }]
        }
      ],
      [],
      settings
    )

    const blocks = groupChatItems(view.items)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].kind).toBe('process')
    if (blocks[0].kind === 'process') {
      expect(blocks[0].entries).toHaveLength(2)
      expect(blocks[0].active).toBe(false)
    }
    expect(blocks[1].kind).toBe('message')
  })

  it('formats root path edge cases and relative timestamp buckets accurately', () => {
    expect(basenamePath('/')).toBe('/')
    expect(basenamePath('')).toBe('')
    expect(formatRelativeTime(0)).toBe('')
    expect(formatRelativeTime(Date.now() - 10_000)).toBe('now')
    expect(formatRelativeTime(Date.now() - 5 * 60_000)).toBe('5m')
    expect(formatRelativeTime(Date.now() - 3 * 3600_000)).toBe('3h')
    expect(formatRelativeTime(Date.now() - 2 * 86400_000)).toBe('2d')
  })

  it('applies incremental events without mutating or replacing untouched items, and groups reasoning-only streaming items', () => {
    const base = buildSessionView(
      [
        {
          type: 'message',
          id: 'u1',
          role: 'user',
          content: [{ type: 'text', text: 'hi' }]
        }
      ],
      [],
      settings
    )
    const untouchedUser = base.items[0]

    const afterStart = applySessionEvents(base, [
      {
        id: 'e1',
        sessionId: 's1',
        seq: 1,
        timestamp: 500,
        payload: { type: 'turn.started', turnId: 't1' }
      },
      {
        id: 'e2',
        sessionId: 's1',
        seq: 2,
        timestamp: 501,
        payload: {
          type: 'message.started',
          messageId: 'r1',
          role: 'assistant',
          channel: 'reasoning'
        }
      }
    ])

    expect(afterStart.turnStartedAt).toBe(500)
    expect(afterStart.activity).toBeNull()
    expect(afterStart.items[0]).toBe(untouchedUser)
    expect(groupChatItems(afterStart.items)).toMatchObject([
      { kind: 'message', message: { id: 'u1' } },
      { kind: 'process', active: true, entries: [{ kind: 'reasoning', text: '', streaming: true }] }
    ])

    const afterDelta = applySessionEvents(afterStart, [
      {
        id: 'e3',
        sessionId: 's1',
        seq: 3,
        timestamp: 502,
        payload: {
          type: 'activity.updated',
          activity: { kind: 'thinking', label: 'Inspecting files' }
        }
      },
      {
        id: 'e4',
        sessionId: 's1',
        seq: 4,
        timestamp: 503,
        payload: {
          type: 'message.delta',
          messageId: 'r1',
          channel: 'reasoning',
          delta: '**Inspecting files**\nReading src'
        }
      }
    ])

    expect(afterDelta.items[0]).toBe(untouchedUser)
    expect(afterDelta.activity).toEqual({
      kind: 'thinking',
      label: 'Inspecting files',
      startedAt: 502
    })
    expect(extractReasoningHeadline('**Inspecting files**\nReading src')).toBe('Inspecting files')
    expect(extractReasoningHeadline('**Partial')).toBeNull()
  })

  it('groups items into turns, summarizes multi-tool runs, and aggregates per-turn file diff rollups', () => {
    const view = buildSessionView(
      [
        {
          type: 'message',
          id: 'u1',
          role: 'user',
          content: [{ type: 'text', text: 'refactor app' }],
          timestamp: 1000
        },
        {
          type: 'tool',
          timestamp: 2000,
          tool: {
            id: 'r1',
            kind: 'read',
            title: 'Read a.ts',
            status: 'completed',
            detail: { kind: 'read', path: 'src/a.ts' }
          }
        },
        {
          type: 'tool',
          timestamp: 2500,
          tool: {
            id: 'r2',
            kind: 'read',
            title: 'Read b.ts',
            status: 'completed',
            detail: { kind: 'read', path: 'src/b.ts' }
          }
        },
        {
          type: 'tool',
          timestamp: 3000,
          tool: {
            id: 'fc1',
            kind: 'file_change',
            title: 'Edit a.ts',
            status: 'completed',
            detail: {
              kind: 'file_change',
              files: [
                {
                  path: 'src/a.ts',
                  oldPath: null,
                  changeKind: 'edited',
                  added: 3,
                  removed: 1,
                  lineNumbersKnown: true,
                  truncated: false,
                  lines: []
                }
              ]
            }
          }
        },
        {
          type: 'message',
          id: 'a1',
          role: 'assistant',
          content: [{ type: 'text', text: 'Refactored cleanly.' }],
          timestamp: 6000
        }
      ],
      [],
      settings
    )

    const turns = groupChatTurns(view.items, { status: 'idle' })
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({
      id: 'u1',
      durationSeconds: 5,
      totalAdded: 3,
      totalRemoved: 1,
      active: false,
      finalMessage: { id: 'a1', text: 'Refactored cleanly.' }
    })
    expect(turns[0].changedFiles).toHaveLength(1)
    expect(turns[0].changedFiles[0].path).toBe('src/a.ts')

    const workBlock = turns[0].workBlocks[0]
    expect(workBlock.kind).toBe('process')
    if (workBlock.kind === 'process') {
      expect(summarizeProcessEntries(workBlock.entries, false).sentence).toBe(
        'Read 2 files and edited 1 file'
      )
      expect(summarizeProcessEntries(workBlock.entries, true).sentence).toBe(
        'Reading 2 files and editing 1 file'
      )
    }
  })

  it('distinguishes reader scroll gestures from programmatic tail following', () => {
    const atBottom = { scrollTop: 500, scrollHeight: 1000, clientHeight: 500 }
    const awayFromBottom = { scrollTop: 300, scrollHeight: 1000, clientHeight: 500 }

    expect(readerGestureLeavesEnd({ kind: 'wheel', deltaY: -20, zoom: false }, atBottom)).toBe(true)
    expect(readerGestureLeavesEnd({ kind: 'wheel', deltaY: -20, zoom: true }, atBottom)).toBe(false)
    expect(shouldShowJumpToLatest(false, awayFromBottom)).toBe(true)
    expect(shouldShowJumpToLatest(true, awayFromBottom)).toBe(false)

    expect(
      nextFollowingEnd({
        following: false,
        programmatic: false,
        geometry: atBottom,
        previousDistanceFromEnd: 40
      })
    ).toBe(true)
    expect(
      nextFollowingEnd({
        following: false,
        programmatic: true,
        geometry: atBottom,
        previousDistanceFromEnd: 40
      })
    ).toBe(false)
  })
})
