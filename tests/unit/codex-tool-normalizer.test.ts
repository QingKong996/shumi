import { describe, expect, it } from 'vitest'

import {
  appendCodexToolOutput,
  applyCodexFileChangePatch,
  classifyCodexNonMessageItem,
  codexItemToolStatus,
  normalizeCodexPlanUpdate,
  normalizeCodexTool,
  unwrapShellCommand
} from '../../src/adapters/codex/tool-normalizer'

describe('Codex tool normalizer (powered by Orca vendor normalizers)', () => {
  it('classifies internal items to ignore or turn into diagnostics', () => {
    expect(classifyCodexNonMessageItem({ type: 'hookPrompt' })).toEqual({ kind: 'ignore' })
    expect(classifyCodexNonMessageItem({ type: 'sleep' })).toEqual({ kind: 'ignore' })
    expect(classifyCodexNonMessageItem({ type: 'contextCompaction' })).toEqual({
      kind: 'diagnostic',
      message: 'Context compacted'
    })
    expect(classifyCodexNonMessageItem({ type: 'enteredReviewMode', review: 'PR #1' })).toEqual({
      kind: 'diagnostic',
      message: 'Entered review mode: PR #1'
    })
    expect(classifyCodexNonMessageItem({ type: 'commandExecution' })).toEqual({ kind: 'tool' })
  })

  it('unwraps POSIX login shells and PowerShell -Command wrappers', () => {
    expect(unwrapShellCommand(`/bin/bash -lc 'git status --short'`)).toBe('git status --short')
    expect(unwrapShellCommand(`zsh -lc "npm run build"`)).toBe('npm run build')
    expect(unwrapShellCommand(`powershell.exe -NoProfile -Command "Get-ChildItem src"`)).toBe(
      'Get-ChildItem src'
    )
    expect(unwrapShellCommand('npm test')).toBe('npm test')
  })

  it('normalizes semantic commandActions into read, search, list, and unwraps command titles', () => {
    const readTool = normalizeCodexTool(
      {
        id: 't1',
        type: 'commandExecution',
        command: 'cat src/app.ts',
        commandActions: [
          { type: 'read', command: 'cat src/app.ts', name: 'app.ts', path: 'src/app.ts' }
        ],
        aggregatedOutput: 'export {}',
        durationMs: 42
      },
      'completed'
    )
    expect(readTool).toMatchObject({
      kind: 'read',
      title: 'Read app.ts',
      subtitle: 'src/app.ts',
      durationMs: 42,
      detail: { kind: 'read', path: 'src/app.ts', output: 'export {}' }
    })

    const cmdTool = normalizeCodexTool(
      {
        id: 't3',
        type: 'commandExecution',
        command: `/bin/bash -lc 'npm test'`,
        cwd: '/repo',
        exitCode: 1,
        aggregatedOutput: 'FAIL'
      },
      'failed'
    )
    expect(cmdTool).toMatchObject({
      kind: 'command',
      title: 'npm test',
      subtitle: 'exit 1',
      status: 'failed',
      detail: { kind: 'command', command: 'npm test', exitCode: 1, output: 'FAIL' }
    })
  })

  it('normalizes unified diffs and *** Begin Patch into line-numbered NativeChatEditFile entries', () => {
    const patched = applyCodexFileChangePatch('p1', [
      {
        path: 'src/a.ts',
        kind: { type: 'update', move_path: null },
        diff: '@@ -10,2 +10,2 @@\n-const a = 1\n+const a = 2\n export { a }'
      },
      {
        path: 'src/new.ts',
        kind: { type: 'add' },
        diff: 'export const x = 1\n'
      }
    ])

    expect(patched).toMatchObject({
      kind: 'file_change',
      title: 'Edit 2 files',
      subtitle: '+2 -1'
    })
    expect(patched.detail.kind).toBe('file_change')
    if (patched.detail.kind === 'file_change') {
      expect(patched.detail.files[0]).toMatchObject({
        path: 'src/a.ts',
        changeKind: 'edited',
        added: 1,
        removed: 1,
        lineNumbersKnown: true
      })
      expect(patched.detail.files[0].lines[0]).toEqual({
        kind: 'del',
        text: 'const a = 1',
        oldLineNumber: 10,
        newLineNumber: null
      })
      expect(patched.detail.files[1]).toMatchObject({
        path: 'src/new.ts',
        changeKind: 'added',
        added: 1,
        removed: 0
      })
    }

    const beginPatch = applyCodexFileChangePatch(
      'p2',
      [
        '*** Begin Patch',
        '*** Update File: src/hello.ts',
        '@@ -1 +1 @@',
        '-old()',
        '+new()',
        '*** End Patch'
      ].join('\n')
    )
    expect(beginPatch.detail.kind).toBe('file_change')
    if (beginPatch.detail.kind === 'file_change') {
      expect(beginPatch.detail.files).toHaveLength(1)
      expect(beginPatch.detail.files[0]).toMatchObject({
        path: 'src/hello.ts',
        added: 1,
        removed: 1
      })
    }
  })

  it('sanitizes web search results and extracts plain text from MCP tool results', () => {
    const searchTool = normalizeCodexTool(
      {
        id: 'w1',
        type: 'webSearch',
        query: 'hono ws',
        results: [
          { title: 'Hono Docs', url: 'https://hono.dev' },
          { title: 'Bad Link', url: 'javascript:alert(1)' }
        ]
      },
      'completed'
    )
    expect(searchTool.detail).toMatchObject({
      kind: 'web_search',
      query: 'hono ws',
      results: [{ title: 'Hono Docs', url: 'https://hono.dev' }]
    })

    const mcpTool = normalizeCodexTool(
      {
        id: 'm1',
        type: 'mcpToolCall',
        server: 'github',
        tool: 'list_issues',
        arguments: { repo: 'shumi' },
        result: {
          content: [
            { type: 'text', text: '#1 Open' },
            { type: 'text', text: '#2 Closed' }
          ],
          structuredContent: null
        }
      },
      'completed'
    )
    expect(mcpTool).toMatchObject({
      kind: 'mcp',
      title: 'github/list_issues',
      detail: {
        kind: 'mcp',
        server: 'github',
        tool: 'list_issues',
        output: '#1 Open\n#2 Closed'
      }
    })

    const appended = appendCodexToolOutput(mcpTool, '\n#3 New')
    expect(appended.detail.kind === 'mcp' && appended.detail.output).toBe(
      '#1 Open\n#2 Closed\n#3 New'
    )
  })

  it('aggregates multi-action commandActions for read, search, list, and mixed pipelines', () => {
    const multiRead = normalizeCodexTool(
      {
        id: 'mr1',
        type: 'commandExecution',
        command: 'cat src/a.ts src/b.ts',
        commandActions: [
          { type: 'read', command: 'cat src/a.ts', name: 'a.ts', path: 'src/a.ts' },
          { type: 'read', command: 'cat src/b.ts', name: 'b.ts', path: 'src/b.ts' }
        ]
      },
      'completed'
    )
    expect(multiRead).toMatchObject({
      kind: 'read',
      title: 'Read 2 files',
      subtitle: 'a.ts, b.ts',
      detail: { kind: 'read', path: 'src/a.ts', paths: ['src/a.ts', 'src/b.ts'] }
    })

    const multiSearch = normalizeCodexTool(
      {
        id: 'ms1',
        type: 'commandExecution',
        command: 'rg foo src && rg bar tests',
        commandActions: [
          { type: 'search', command: 'rg foo src', query: 'foo', path: 'src' },
          { type: 'search', command: 'rg bar tests', query: 'bar', path: 'tests' }
        ]
      },
      'completed'
    )
    expect(multiSearch).toMatchObject({
      kind: 'search',
      title: 'Search 2 queries',
      subtitle: '2 paths',
      detail: {
        kind: 'search',
        query: 'foo',
        queries: ['foo', 'bar'],
        path: 'src',
        paths: ['src', 'tests']
      }
    })

    const multiList = normalizeCodexTool(
      {
        id: 'ml1',
        type: 'commandExecution',
        command: 'ls src tests',
        commandActions: [
          { type: 'listFiles', command: 'ls src', path: 'src' },
          { type: 'listFiles', command: 'ls tests', path: 'tests' }
        ]
      },
      'completed'
    )
    expect(multiList).toMatchObject({
      kind: 'list',
      title: 'List 2 directories',
      subtitle: 'src, tests',
      detail: { kind: 'list', path: 'src', paths: ['src', 'tests'] }
    })

    const mixed = normalizeCodexTool(
      {
        id: 'mx1',
        type: 'commandExecution',
        command: `/bin/bash -lc 'cat package.json | rg vitest'`,
        commandActions: [
          { type: 'read', command: 'cat package.json', name: 'package.json', path: 'package.json' },
          { type: 'search', command: 'rg vitest', query: 'vitest', path: null },
          { type: 'unknown', command: 'wc -l' }
        ]
      },
      'completed'
    )
    expect(mixed).toMatchObject({
      kind: 'command',
      title: 'cat package.json | rg vitest',
      detail: {
        kind: 'command',
        actions: ['Read package.json', 'Search "vitest"']
      }
    })
  })

  it('normalizes webSearch openPage, findInPage, and multi-query search actions', () => {
    const openPage = normalizeCodexTool(
      {
        id: 'ws1',
        type: 'webSearch',
        query: '',
        action: { type: 'openPage', url: 'https://hono.dev/docs/api/routing' }
      },
      'completed'
    )
    expect(openPage).toMatchObject({
      kind: 'web_search',
      title: 'Open hono.dev/docs/api/routing',
      subtitle: 'https://hono.dev/docs/api/routing',
      detail: {
        kind: 'web_search',
        action: 'open_page',
        url: 'https://hono.dev/docs/api/routing'
      }
    })

    const findInPage = normalizeCodexTool(
      {
        id: 'ws2',
        type: 'webSearch',
        query: '',
        action: { type: 'findInPage', url: 'https://hono.dev/docs', pattern: 'middleware' }
      },
      'completed'
    )
    expect(findInPage).toMatchObject({
      kind: 'web_search',
      title: 'Find "middleware"',
      subtitle: 'https://hono.dev/docs',
      detail: {
        kind: 'web_search',
        action: 'find_in_page',
        url: 'https://hono.dev/docs',
        pattern: 'middleware'
      }
    })

    const multiQuery = normalizeCodexTool(
      {
        id: 'ws3',
        type: 'webSearch',
        query: 'vitest property testing',
        action: {
          type: 'search',
          query: 'vitest property testing',
          queries: ['vitest property testing', 'fast-check vitest']
        }
      },
      'completed'
    )
    expect(multiQuery).toMatchObject({
      kind: 'web_search',
      subtitle: '2 queries',
      detail: {
        kind: 'web_search',
        action: 'search',
        query: 'vitest property testing',
        queries: ['vitest property testing', 'fast-check vitest']
      }
    })
  })

  it('normalizes plan updates and TodoWrite/update_plan tools into todo checklists', () => {
    const planRunning = normalizeCodexPlanUpdate(
      'turn_1',
      {
        explanation: 'Refactor adapters',
        plan: [
          { step: 'Update schema', status: 'completed' },
          { step: 'Update normalizer', status: 'inProgress' },
          { step: 'Add tests', status: 'pending' }
        ]
      },
      'running'
    )
    expect(planRunning).toEqual({
      id: 'plan:turn_1',
      kind: 'todo',
      title: 'Plan (1/3)',
      subtitle: 'Refactor adapters',
      status: 'running',
      durationMs: null,
      detail: {
        kind: 'todo',
        explanation: 'Refactor adapters',
        items: [
          { text: 'Update schema', status: 'completed' },
          { text: 'Update normalizer', status: 'in_progress' },
          { text: 'Add tests', status: 'pending' }
        ]
      }
    })

    const todoTool = normalizeCodexTool(
      {
        id: 'td1',
        type: 'dynamicToolCall',
        tool: 'update_plan',
        arguments: {
          plan: [{ step: 'Done', status: 'completed' }]
        }
      },
      'completed'
    )
    expect(todoTool).toMatchObject({
      kind: 'todo',
      title: 'Plan (1/1)',
      detail: { kind: 'todo', items: [{ text: 'Done', status: 'completed' }] }
    })

    expect(appendCodexToolOutput(todoTool, 'ignored')).toBe(todoTool)
  })

  it('normalizes imageGeneration and functionCallOutput items without leaking base64 payloads', () => {
    const generated = normalizeCodexTool(
      {
        id: 'img1',
        type: 'imageGeneration',
        status: 'completed',
        revisedPrompt: 'Minimal monochrome app icon',
        savedPath: '/repo/icon.png',
        failure: null,
        result: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'
      },
      'completed'
    )
    expect(generated).toEqual({
      id: 'img1',
      kind: 'image_gen',
      title: 'Generate icon.png',
      subtitle: '/repo/icon.png',
      status: 'completed',
      durationMs: null,
      detail: {
        kind: 'image_gen',
        prompt: 'Minimal monochrome app icon',
        savedPath: '/repo/icon.png',
        statusText: 'completed'
      }
    })

    const failedImg = normalizeCodexTool(
      {
        id: 'img2',
        type: 'imageGeneration',
        status: 'failed',
        revisedPrompt: null,
        failure: { type: 'usageLimitExceeded', limitId: 'daily', resetsAt: 1700000000 }
      },
      codexItemToolStatus({
        type: 'imageGeneration',
        status: 'completed',
        failure: { type: 'usageLimitExceeded', limitId: 'daily', resetsAt: 1700000000 }
      })
    )
    expect(failedImg).toMatchObject({
      kind: 'image_gen',
      status: 'failed',
      detail: {
        kind: 'image_gen',
        error: 'Usage limit exceeded (daily) · resets at 2023-11-14T22:13:20.000Z'
      }
    })

    const fnOut = normalizeCodexTool(
      {
        id: 'fn1',
        type: 'functionCallOutput',
        namespace: 'browser',
        name: 'snapshot',
        output: [
          { type: 'input_text', text: 'DOM ready' },
          { type: 'input_image', image_url: 'data:image/png;base64,...' },
          { type: 'input_audio', file_id: 'aud_1' },
          { type: 'encrypted_content', encrypted_content: 'abc' }
        ]
      },
      'completed'
    )
    expect(fnOut).toMatchObject({
      kind: 'generic',
      title: 'browser/snapshot',
      subtitle: 'browser',
      detail: {
        kind: 'generic',
        name: 'browser/snapshot',
        output: 'DOM ready\n[image]\n[audio]\n[encrypted content]'
      }
    })
  })

  it('normalizes collabAgentToolCall and subAgentActivity with agent states and metadata', () => {
    const collab = normalizeCodexTool(
      {
        id: 'ag1',
        type: 'collabAgentToolCall',
        tool: 'wait',
        status: 'completed',
        senderThreadId: 'thr_root',
        receiverThreadIds: ['thr_a', 'thr_b'],
        prompt: 'Audit normalizer',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        agentsStates: {
          thr_a: { status: 'completed', message: 'All green' },
          thr_b: { status: 'errored', message: 'Timeout' }
        }
      },
      'completed'
    )
    expect(collab).toMatchObject({
      kind: 'agent',
      title: 'wait: Audit normalizer',
      subtitle: 'gpt-5.4 · high',
      detail: {
        kind: 'agent',
        action: 'wait',
        prompt: 'Audit normalizer',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        receiverIds: ['thr_a', 'thr_b'],
        agents: [
          { id: 'thr_a', status: 'completed', message: 'All green' },
          { id: 'thr_b', status: 'errored', message: 'Timeout' }
        ]
      }
    })

    const activityItem = {
      id: 'sub1',
      type: 'subAgentActivity',
      kind: 'interrupted',
      agentThreadId: 'thr_sub',
      agentPath: 'root/reviewer',
      model: 'gpt-5.4-mini',
      reasoningEffort: 'low'
    }
    const activity = normalizeCodexTool(activityItem, codexItemToolStatus(activityItem))
    expect(activity).toMatchObject({
      kind: 'agent',
      title: 'interrupted: root/reviewer',
      subtitle: 'gpt-5.4-mini · low',
      status: 'cancelled',
      detail: {
        kind: 'agent',
        action: 'interrupted',
        agentPath: 'root/reviewer',
        agentThreadId: 'thr_sub',
        model: 'gpt-5.4-mini',
        reasoningEffort: 'low'
      }
    })
  })
})
