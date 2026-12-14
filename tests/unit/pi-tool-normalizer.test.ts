import { describe, expect, it } from 'vitest'

import {
  historyFromPiMessages,
  normalizePiBashExecution,
  normalizePiTool
} from '../../src/adapters/pi/tool-normalizer'

describe('Pi tool normalizer and message history hydration', () => {
  it('normalizes bash, powershell, read ranges, grep, find, ls, todo, mcp, and truncates oversized output', () => {
    const bash = normalizePiTool({
      id: 't1',
      toolName: 'bash',
      args: { command: 'npm test' },
      status: 'completed',
      result: { content: [{ type: 'text', text: 'all passed' }], details: { exitCode: 0 } },
      durationMs: 420
    })
    expect(bash).toMatchObject({
      id: 't1',
      kind: 'command',
      status: 'completed',
      durationMs: 420,
      detail: { kind: 'command', command: 'npm test', output: 'all passed', exitCode: 0 }
    })

    const ps = normalizePiTool({
      id: 't2',
      toolName: 'powershell',
      args: { command: 'Get-ChildItem' },
      status: 'failed',
      result: { content: [{ type: 'text', text: 'error' }], details: { exit_code: 1 } }
    })
    expect(ps.detail).toMatchObject({ kind: 'command', command: 'Get-ChildItem', exitCode: 1 })

    const readRange = normalizePiTool({
      id: 't3',
      toolName: 'read',
      args: { path: 'src/index.ts', offset: 10, limit: 20 },
      status: 'completed',
      result: { content: [{ type: 'text', text: 'const x = 1' }] }
    })
    expect(readRange).toMatchObject({
      kind: 'read',
      title: 'Read index.ts',
      subtitle: 'src/index.ts:10-29',
      detail: { kind: 'read', path: 'src/index.ts', output: 'const x = 1' }
    })

    expect(
      normalizePiTool({
        id: 't3b',
        toolName: 'read',
        args: { path: 'src/a.ts', offset: 12 },
        status: 'completed'
      }).subtitle
    ).toBe('src/a.ts:12')

    expect(
      normalizePiTool({
        id: 't3c',
        toolName: 'read',
        args: {},
        status: 'completed'
      }).title
    ).toBe('Read file')

    expect(
      normalizePiTool({
        id: 't4',
        toolName: 'grep',
        args: { pattern: 'HarnessAdapter', path: 'src' },
        status: 'completed',
        result: { content: [{ type: 'text', text: 'src/core/ports/harness.ts:44' }] }
      }).detail
    ).toMatchObject({
      kind: 'search',
      query: 'HarnessAdapter',
      path: 'src',
      output: 'src/core/ports/harness.ts:44'
    })

    expect(
      normalizePiTool({
        id: 't4b',
        toolName: 'find',
        args: { pattern: '*.test.ts', path: 'tests' },
        status: 'completed',
        result: { content: [{ type: 'text', text: 'tests/unit/pi-session.test.ts' }] }
      })
    ).toMatchObject({
      kind: 'search',
      title: 'Find *.test.ts',
      subtitle: 'tests'
    })

    expect(
      normalizePiTool({
        id: 't5',
        toolName: 'ls',
        args: { path: 'src/adapters' },
        status: 'completed',
        result: { content: [{ type: 'text', text: 'codex/\npi/' }] }
      }).detail
    ).toMatchObject({ kind: 'list', path: 'src/adapters' })

    expect(
      normalizePiTool({
        id: 't5b',
        toolName: 'todowrite',
        args: {
          explanation: 'Rollout plan',
          todos: [
            { content: 'Write adapter', status: 'completed' },
            { content: 'Add tests', status: 'in_progress' },
            { content: 'Ship PR', status: 'pending' }
          ]
        },
        status: 'running'
      })
    ).toMatchObject({
      kind: 'todo',
      title: 'Plan (1/3)',
      subtitle: 'Rollout plan',
      detail: {
        kind: 'todo',
        explanation: 'Rollout plan',
        items: [
          { text: 'Write adapter', status: 'completed' },
          { text: 'Add tests', status: 'in_progress' },
          { text: 'Ship PR', status: 'pending' }
        ]
      }
    })

    expect(
      normalizePiTool({
        id: 't6',
        toolName: 'mcp__github__list_issues',
        args: { repo: 'shumi' },
        status: 'failed',
        result: { content: [{ type: 'text', text: 'rate limited' }] }
      }).detail
    ).toMatchObject({
      kind: 'mcp',
      server: 'Github',
      tool: 'list issues',
      error: 'rate limited'
    })

    const hugeOutput = 'x'.repeat(70_000)
    const generic = normalizePiTool({
      id: 't7',
      toolName: 'custom_ext_tool',
      args: { foo: 'bar' },
      status: 'completed',
      result: { content: [{ type: 'text', text: hugeOutput }] }
    })
    expect(generic.detail.kind).toBe('generic')
    if (generic.detail.kind === 'generic') {
      expect(generic.detail.output?.endsWith('\n… (truncated)')).toBe(true)
      expect(generic.detail.output?.length).toBeLessThan(hugeOutput.length)
    }
  })

  it('handles edit fallback diffs from args, empty edits, and previous file retention', () => {
    const editFromArgs = normalizePiTool({
      id: 'e2',
      toolName: 'edit',
      args: { path: 'src/legacy.ts', oldText: 'oldLine', newText: 'newLine1\nnewLine2' },
      status: 'running'
    })
    expect(editFromArgs.detail.kind).toBe('file_change')
    if (editFromArgs.detail.kind === 'file_change') {
      expect(editFromArgs.detail.files[0]).toMatchObject({
        path: 'src/legacy.ts',
        added: 2,
        removed: 1,
        lineNumbersKnown: false
      })
    }

    const retained = normalizePiTool({
      id: 'e2',
      toolName: 'edit',
      args: {},
      status: 'completed',
      previous: editFromArgs
    })
    expect(retained.detail.kind).toBe('file_change')
    if (retained.detail.kind === 'file_change') {
      expect(retained.detail.files).toHaveLength(1)
    }

    const editNoDiff = normalizePiTool({
      id: 'e3',
      toolName: 'edit',
      args: { path: 'src/empty.ts' },
      status: 'running'
    })
    expect(editNoDiff.detail.kind).toBe('file_change')
    if (editNoDiff.detail.kind === 'file_change') {
      expect(editNoDiff.detail.files[0]?.lines).toEqual([])
    }
  })

  it('filters hidden system/custom messages and preserves summaries, missing toolResult fallback, and bashExecution statuses', () => {
    expect(historyFromPiMessages(null)).toEqual([])

    const history = historyFromPiMessages([
      { role: 'system', content: 'hidden system prompt', timestamp: 1 },
      { role: 'user', content: 'Inspect package.json', timestamp: 2 },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Checking manifest' },
          { type: 'text', text: 'Reading it now.' },
          { type: 'toolCall', id: 'call_missing', name: 'ls', arguments: { path: '.' } }
        ],
        timestamp: 3
      },
      {
        role: 'bashExecution',
        command: 'git status',
        output: 'clean',
        exitCode: 0,
        cancelled: false,
        timestamp: 4
      },
      {
        role: 'compactionSummary',
        summary: 'Earlier turns summarized.',
        tokensBefore: 10000,
        timestamp: 5
      },
      {
        role: 'branchSummary',
        summary: 'Left alternate branch.',
        fromId: 'e1',
        timestamp: 6
      },
      {
        role: 'custom',
        customType: 'ext-hidden',
        content: 'do not show',
        display: false,
        timestamp: 7
      },
      {
        role: 'custom',
        customType: 'ext-note',
        content: 'Extension note',
        display: true,
        timestamp: 8
      }
    ])

    expect(history).toHaveLength(7)
    expect(history[1]).toMatchObject({
      type: 'message',
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'Checking manifest' },
        { type: 'text', text: 'Reading it now.' }
      ]
    })
    expect(history[2]).toMatchObject({
      type: 'tool',
      tool: { id: 'call_missing', kind: 'list', status: 'completed' }
    })
    expect(history[4]).toMatchObject({
      type: 'message',
      role: 'system',
      content: [{ type: 'text', text: 'Earlier turns summarized.' }]
    })
    expect(history[5]).toMatchObject({
      type: 'message',
      role: 'system',
      content: [{ type: 'text', text: 'Left alternate branch.' }]
    })
    expect(history[6]).toMatchObject({
      type: 'message',
      role: 'system',
      content: [{ type: 'text', text: 'Extension note' }]
    })

    expect(
      normalizePiBashExecution('b1', {
        command: 'exit 2',
        output: 'boom',
        exitCode: 2,
        cancelled: false
      }).status
    ).toBe('failed')
    expect(
      normalizePiBashExecution('b2', {
        command: 'sleep 10',
        output: '',
        cancelled: true
      }).status
    ).toBe('cancelled')
  })
})
