import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import type { ShumiEventPayload } from '../../src/core/protocol'
import { PI_STEERING_MODE_KEY } from '../../src/adapters/pi/protocol-helpers'
import type { PiJsonRecord, PiRpcTransport } from '../../src/adapters/pi/rpc-transport'
import { PiHarnessSession } from '../../src/adapters/pi/session'
import {
  encodePiSessionDirName,
  findPiSessionFileById,
  listPiSessions,
  resolvePiSessionsRoot
} from '../../src/adapters/pi/sessions-store'

function createFakePiTransport() {
  const sent: PiJsonRecord[] = []
  const recordListeners = new Set<(record: PiJsonRecord) => void>()
  const closeListeners = new Set<(error: Error) => void>()
  let closed = false

  const transport: PiRpcTransport = {
    pid: 4321,
    send(record) {
      if (closed) throw new Error('closed')
      sent.push(record)
    },
    onRecord(listener) {
      recordListeners.add(listener)
      return () => recordListeners.delete(listener)
    },
    onClose(listener) {
      closeListeners.add(listener)
      return () => closeListeners.delete(listener)
    },
    async close(error) {
      if (closed) return
      closed = true
      if (error) {
        for (const listener of closeListeners) listener(error)
      }
    }
  }

  return {
    transport,
    sent,
    get isClosed() {
      return closed
    },
    receive(record: PiJsonRecord) {
      for (const listener of recordListeners) listener(record)
    },
    replyOk(req: PiJsonRecord, data?: unknown) {
      this.receive({
        id: req.id,
        type: 'response',
        command: req.type,
        success: true,
        ...(data !== undefined ? { data } : {})
      })
    },
    replyErr(req: PiJsonRecord, error: string) {
      this.receive({
        id: req.id,
        type: 'response',
        command: req.type,
        success: false,
        error
      })
    },
    crash(error: Error) {
      closed = true
      for (const listener of closeListeners) listener(error)
    }
  }
}

describe('PiHarnessSession', () => {
  it('opens with initial settings, streams thinking/text/tool updates, steers, and settles cleanly', async () => {
    const fake = createFakePiTransport()
    const events: ShumiEventPayload[] = []
    const session = new PiHarnessSession(fake.transport, { emit: (e) => events.push(e) })

    const openPromise = session.open({
      cwd: '/workspace/app',
      settings: {
        model: 'deepseek/deepseek-flash',
        effort: 'low',
        values: { [PI_STEERING_MODE_KEY]: 'all' }
      }
    })
    fake.replyOk(fake.sent[0], {
      sessionId: 'pi-sess-1',
      model: { provider: 'deepseek', id: 'deepseek-v4-pro', contextWindow: 1000000 },
      thinkingLevel: 'high',
      steeringMode: 'one-at-a-time',
      isStreaming: false
    })
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(
      fake.sent.find((r) => r.type === 'set_model')!,
      {
        provider: 'deepseek',
        id: 'deepseek-flash',
        contextWindow: 1000000
      }
    )
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(fake.sent.find((r) => r.type === 'set_thinking_level')!)
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(fake.sent.find((r) => r.type === 'set_steering_mode')!)
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(fake.sent.at(-1)!, {
      sessionId: 'pi-sess-1',
      model: { provider: 'deepseek', id: 'deepseek-flash', contextWindow: 1000000 },
      thinkingLevel: 'low',
      steeringMode: 'all',
      isStreaming: false
    })
    await openPromise

    expect(session.nativeSessionId).toBe('pi-sess-1')
    expect(session.cwd).toBe('/workspace/app')
    expect(session.getSettings()).toEqual({
      model: 'deepseek/deepseek-flash',
      effort: 'low',
      values: { [PI_STEERING_MODE_KEY]: 'all' }
    })

    await expect(session.send('   ')).rejects.toThrow('Prompt text is empty')

    const handledPromise = session.send('/ext-cmd')
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(fake.sent.at(-1)!, { disposition: 'handled' })
    await handledPromise
    expect(events.some((e) => e.type === 'turn.started')).toBe(false)

    const sendPromise = session.send('Fix the bug')
    await new Promise((r) => setTimeout(r, 0))
    const promptReq = fake.sent.at(-1)!
    expect(promptReq).toMatchObject({ type: 'prompt', message: 'Fix the bug' })
    expect(promptReq.streamingBehavior).toBeUndefined()
    fake.replyOk(promptReq, { disposition: 'started' })
    await sendPromise

    fake.receive({ type: 'agent_start' })
    fake.receive({ type: 'message_end', message: { role: 'user', content: 'Fix the bug' } })
    fake.receive({ type: 'message_start', message: { role: 'assistant', content: [] } })
    fake.receive({
      type: 'message_update',
      usage: { input: 120, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 130 },
      assistantMessageEvent: { type: 'thinking_start', contentIndex: 0 }
    })
    fake.receive({
      type: 'message_update',
      assistantMessageEvent: {
        type: 'thinking_delta',
        contentIndex: 0,
        delta: '**Inspecting files**\nChecking src/index.ts'
      }
    })
    fake.receive({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_end', contentIndex: 0 }
    })
    fake.receive({
      type: 'tool_execution_start',
      toolCallId: 'call_edit',
      toolName: 'edit',
      args: { path: 'src/index.ts', edits: [{ oldText: 'a', newText: 'b' }] }
    })
    fake.receive({
      type: 'tool_execution_update',
      toolCallId: 'call_edit',
      toolName: 'edit',
      partialResult: { content: [{ type: 'text', text: 'Applying patch...' }] }
    })
    fake.receive({
      type: 'tool_execution_end',
      toolCallId: 'call_edit',
      toolName: 'edit',
      isError: false,
      durationMs: 55,
      result: {
        content: [{ type: 'text', text: 'Updated src/index.ts' }],
        details: { patch: '@@ -1,1 +1,1 @@\n-a\n+b\n' }
      }
    })

    const steerPromise = session.send('Also update tests')
    await new Promise((r) => setTimeout(r, 0))
    const steerReq = fake.sent.at(-1)!
    expect(steerReq).toMatchObject({
      type: 'prompt',
      message: 'Also update tests',
      streamingBehavior: 'steer'
    })
    fake.replyOk(steerReq, { disposition: 'queued' })
    await steerPromise

    fake.receive({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_start', contentIndex: 1 }
    })
    fake.receive({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: 'Done!' }
    })
    fake.receive({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '**Inspecting files**\nChecking src/index.ts' },
          { type: 'text', text: 'Done!' }
        ],
        stopReason: 'stop'
      }
    })
    fake.receive({
      type: 'message_end',
      message: { role: 'bashExecution', command: 'echo ok', output: 'ok', exitCode: 0 }
    })
    fake.receive({ type: 'agent_settled', aborted: false })

    const updatedTool = events.find((e) => e.type === 'tool.updated' && e.tool.id === 'call_edit')
    expect(updatedTool?.type).toBe('tool.updated')
    if (updatedTool?.type === 'tool.updated') {
      expect(updatedTool.tool.detail).toMatchObject({ output: 'Applying patch...' })
    }
    const completedTool = events.find(
      (e) => e.type === 'tool.completed' && e.tool.id === 'call_edit'
    )
    expect(completedTool?.type).toBe('tool.completed')
    if (
      completedTool?.type === 'tool.completed' &&
      completedTool.tool.detail.kind === 'file_change'
    ) {
      expect(completedTool.tool.detail.files[0]?.path).toBe('src/index.ts')
      expect(completedTool.tool.detail.files[0]?.added).toBe(1)
    }

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'activity.updated',
        activity: expect.objectContaining({ kind: 'thinking', label: 'Inspecting files' })
      })
    )
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'turn.completed', status: 'completed' })
    )
    expect(events.at(-1)).toEqual({ type: 'session.status', status: 'idle' })
  })

  it('hydrates history on resume, updates settings, validates invalid patches, and bridges all extension UI methods', async () => {
    const fake = createFakePiTransport()
    const events: ShumiEventPayload[] = []
    const session = new PiHarnessSession(fake.transport, { emit: (e) => events.push(e) })

    const openPromise = session.open({ cwd: '/repo', resumeId: 'pi-existing' })
    fake.replyOk(fake.sent[0], {
      sessionId: 'pi-existing',
      model: { provider: 'deepseek', id: 'deepseek-v4-pro', contextWindow: 1000000 },
      thinkingLevel: 'high',
      steeringMode: 'one-at-a-time',
      isStreaming: false
    })
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(
      fake.sent.find((r) => r.type === 'get_messages')!,
      {
        messages: [{ role: 'user', content: 'Hello earlier', timestamp: 100 }]
      }
    )
    fake.replyOk(
      fake.sent.find((r) => r.type === 'get_session_stats')!,
      {
        tokens: { input: 500, output: 100, total: 600 },
        contextUsage: { tokens: 600, contextWindow: 1000000 }
      }
    )
    await openPromise

    expect(session.initialHistory).toHaveLength(1)
    expect(events).toContainEqual({
      type: 'usage.updated',
      usage: {
        inputTokens: 500,
        outputTokens: 100,
        totalTokens: 600,
        contextTokens: 600,
        contextWindow: 1000000
      }
    })

    await expect(session.updateSettings({ model: 'invalid-model' })).rejects.toThrow(
      'Invalid Pi model id'
    )
    await expect(session.updateSettings({ effort: 'bogus' })).rejects.toThrow(
      'Unsupported Pi thinking level'
    )
    await expect(
      session.updateSettings({ values: { [PI_STEERING_MODE_KEY]: 'invalid' } })
    ).rejects.toThrow('Unsupported Pi steeringMode')

    fake.receive({ type: 'thinking_level_changed', level: 'max' })
    expect(session.getSettings().effort).toBe('max')

    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-notify',
      method: 'notify',
      message: 'Watch out',
      notifyType: 'warning'
    })
    expect(events).toContainEqual({
      type: 'diagnostic',
      level: 'warning',
      message: 'Watch out'
    })

    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-confirm',
      method: 'confirm',
      title: 'Proceed?',
      message: 'Will run script'
    })
    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-confirm',
      method: 'confirm',
      title: 'Duplicate ignored'
    })
    await session.respond('ui-confirm', {
      answers: [{ questionId: 'confirm', optionId: 'cancel' }]
    })
    expect(fake.sent.at(-1)).toEqual({
      type: 'extension_ui_response',
      id: 'ui-confirm',
      confirmed: false
    })

    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-select',
      method: 'select',
      title: 'Pick target',
      options: ['dev', 'prod']
    })
    await session.respond('ui-select', {
      answers: [{ questionId: 'selection', optionId: 'opt-1' }]
    })
    expect(fake.sent.at(-1)).toEqual({
      type: 'extension_ui_response',
      id: 'ui-select',
      value: 'prod'
    })

    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-input',
      method: 'input',
      title: 'Enter tag',
      placeholder: 'v1.0.0'
    })
    await session.respond('ui-input', { answers: [], cancelled: true })
    expect(fake.sent.at(-1)).toEqual({
      type: 'extension_ui_response',
      id: 'ui-input',
      cancelled: true
    })

    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-editor',
      method: 'editor',
      title: 'Edit template',
      prefill: 'line1\nline2'
    })
    await session.respond('ui-editor', { answers: [{ questionId: 'value', text: 'edited text' }] })
    expect(fake.sent.at(-1)).toEqual({
      type: 'extension_ui_response',
      id: 'ui-editor',
      value: 'edited text'
    })
    await expect(session.respond('unknown-id', { answers: [] })).rejects.toThrow('not waiting')

    fake.receive({ type: 'agent_start' })
    const abortPromise = session.interrupt()
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(
      fake.sent.find((r) => r.type === 'clear_queue')!,
      { steering: [], followUp: [] }
    )
    await new Promise((r) => setTimeout(r, 0))
    fake.replyOk(fake.sent.find((r) => r.type === 'abort')!)
    await abortPromise

    fake.receive({ type: 'agent_settled', aborted: true })
    expect(events.some((e) => e.type === 'turn.completed' && e.status === 'cancelled')).toBe(true)

    await session.stop()
    expect(events.some((e) => e.type === 'session.ended' && e.reason === 'stopped')).toBe(true)
  })

  it('handles compaction, retries, assistant errors, extension errors, open failure, and crash cleanup', async () => {
    const failing = createFakePiTransport()
    const failingSession = new PiHarnessSession(failing.transport, { emit: () => undefined })
    const failOpen = failingSession.open({ cwd: '/repo' })
    failing.replyErr(failing.sent[0], 'boom')
    await expect(failOpen).rejects.toThrow('boom')
    expect(failing.isClosed).toBe(true)

    const fake = createFakePiTransport()
    const events: ShumiEventPayload[] = []
    const session = new PiHarnessSession(fake.transport, { emit: (e) => events.push(e) })

    const openPromise = session.open({ cwd: '/repo' })
    fake.replyOk(fake.sent[0], { sessionId: 's-err', thinkingLevel: 'off', isStreaming: false })
    await openPromise

    fake.receive({ type: 'compaction_start', reason: 'threshold' })
    expect(events.at(-1)).toMatchObject({
      type: 'activity.updated',
      activity: { kind: 'compacting' }
    })
    fake.receive({ type: 'compaction_end', aborted: false })
    expect(events).toContainEqual({
      type: 'diagnostic',
      level: 'info',
      message: 'Context compacted'
    })
    fake.receive({ type: 'compaction_end', aborted: false, errorMessage: 'Compaction failed' })
    expect(events).toContainEqual({
      type: 'diagnostic',
      level: 'error',
      message: 'Compaction failed'
    })

    fake.receive({
      type: 'auto_retry_start',
      attempt: 1,
      maxAttempts: 3,
      errorMessage: '529 overloaded'
    })
    expect(events).toContainEqual({
      type: 'diagnostic',
      level: 'warning',
      message: 'Retry 1/3: 529 overloaded'
    })
    fake.receive({ type: 'auto_retry_end', success: false, finalError: 'Exhausted retries' })
    fake.receive({ type: 'extension_error', error: 'Hook threw' })
    expect(events).toContainEqual({ type: 'diagnostic', level: 'error', message: 'Hook threw' })

    fake.receive({ type: 'agent_start' })
    fake.receive({
      type: 'message_end',
      message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Provider 500' }
    })
    fake.receive({ type: 'agent_settled', aborted: false })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'turn.completed', status: 'failed', message: 'Provider 500' })
    )

    fake.receive({ type: 'agent_start' })
    fake.receive({
      type: 'extension_ui_request',
      id: 'ui-dangling',
      method: 'input',
      title: 'Pending'
    })
    fake.crash(new Error('SIGKILL'))
    expect(events).toContainEqual({
      type: 'request.closed',
      requestId: 'ui-dangling',
      outcome: 'expired'
    })
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'turn.completed', status: 'failed', message: 'SIGKILL' })
    )
    expect(events).toContainEqual({
      type: 'session.ended',
      reason: 'exited',
      message: 'SIGKILL'
    })
  })
})

describe('Pi sessions store discovery', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resolves session roots from env vars and tilde paths', () => {
    expect(resolvePiSessionsRoot({ PI_CODING_AGENT_SESSION_DIR: '~/custom-pi-sessions' })).toBe(
      join(homedir(), 'custom-pi-sessions')
    )
    expect(resolvePiSessionsRoot({ PI_CODING_AGENT_DIR: '~/custom-agent' })).toBe(
      join(homedir(), 'custom-agent', 'sessions')
    )
    expect(resolvePiSessionsRoot({})).toBe(join(homedir(), '.pi', 'agent', 'sessions'))
  })

  it('discovers sessions, skips empty/corrupt files, deduplicates ids, filters by cwd, and resolves files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'shumi-pi-sessions-'))
    tempDirs.push(root)

    const projA = join(root, 'alpha')
    const projB = join(root, 'beta')
    const dirA = join(root, encodePiSessionDirName(projA))
    const dirB = join(root, encodePiSessionDirName(projB))
    mkdirSync(dirA, { recursive: true })
    mkdirSync(dirB, { recursive: true })

    writeFileSync(join(dirA, 'corrupt.jsonl'), 'not json\n{"type":"message"}\n', 'utf8')
    writeFileSync(
      join(dirA, 'empty-header-only.jsonl'),
      `${JSON.stringify({ type: 'session', version: 3, id: 'empty-1', cwd: projA })}\n`,
      'utf8'
    )

    const fileA = join(dirA, '2026-12-13_sess-a.jsonl')
    writeFileSync(
      fileA,
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'sess-a',
          timestamp: '2026-12-13T10:00:00.000Z',
          cwd: projA
        }),
        JSON.stringify({
          type: 'model_change',
          id: 'm1',
          parentId: null,
          timestamp: '2026-12-13T10:00:01.000Z',
          provider: 'deepseek',
          modelId: 'deepseek-v4-pro'
        }),
        JSON.stringify({
          type: 'thinking_level_change',
          id: 't1',
          parentId: 'm1',
          timestamp: '2026-12-13T10:00:02.000Z',
          thinkingLevel: 'high'
        }),
        JSON.stringify({
          type: 'message',
          id: 'u1',
          parentId: 't1',
          timestamp: '2026-12-13T10:00:03.000Z',
          message: { role: 'user', content: 'Implement Pi CLI adapter', timestamp: 1797156003000 }
        }),
        JSON.stringify({
          type: 'session_info',
          id: 'i1',
          parentId: 'u1',
          timestamp: '2026-12-13T10:05:00.000Z',
          name: 'Pi CLI integration'
        })
      ].join('\n'),
      'utf8'
    )

    const fileADup = join(dirA, '2026-12-13_sess-a-older.jsonl')
    writeFileSync(
      fileADup,
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'sess-a',
          timestamp: '2026-12-13T08:00:00.000Z',
          cwd: projA
        }),
        JSON.stringify({
          type: 'message',
          id: 'u0',
          parentId: null,
          timestamp: '2026-12-13T08:00:01.000Z',
          message: { role: 'user', content: 'Older copy', timestamp: 1797148801000 }
        })
      ].join('\n'),
      'utf8'
    )

    const fileB = join(dirB, '2026-12-13_sess-b.jsonl')
    writeFileSync(
      fileB,
      [
        JSON.stringify({
          type: 'session',
          version: 3,
          id: 'sess-b',
          timestamp: '2026-12-13T09:00:00.000Z',
          cwd: projB
        }),
        JSON.stringify({
          type: 'message',
          id: 'u2',
          parentId: null,
          timestamp: '2026-12-13T09:01:00.000Z',
          message: { role: 'user', content: 'Refactor auth', timestamp: 1797152460000 }
        })
      ].join('\n'),
      'utf8'
    )

    const all = await listPiSessions({}, { sessionsRoot: root })
    expect(all).toHaveLength(2)
    expect(all[0]).toMatchObject({
      id: 'sess-a',
      harness: 'pi',
      title: 'Pi CLI integration',
      preview: 'Implement Pi CLI adapter',
      model: 'deepseek/deepseek-v4-pro',
      effort: 'high'
    })

    const onlyB = await listPiSessions({ cwd: projB }, { sessionsRoot: root })
    expect(onlyB.map((s) => s.id)).toEqual(['sess-b'])

    expect(await findPiSessionFileById('sess-a', projA, { sessionsRoot: root })).toBe(fileA)
    expect(await findPiSessionFileById(fileB, undefined, { sessionsRoot: root })).toBe(fileB)
    expect(await findPiSessionFileById('missing-id', projA, { sessionsRoot: root })).toBeNull()
  })
})
