import { describe, expect, it } from 'vitest'

import type { ShumiEventPayload } from '../../src/core/protocol'
import type { JsonlRecord, JsonlRpcTransport } from '../../src/adapters/codex/jsonl-rpc'
import { CODEX_APPROVAL_KEY, CODEX_SANDBOX_KEY } from '../../src/adapters/codex/protocol-helpers'
import { CodexHarnessSession } from '../../src/adapters/codex/session'

function createFakeTransport() {
  const sent: JsonlRecord[] = []
  const recordListeners = new Set<(record: JsonlRecord) => void>()
  const closeListeners = new Set<(error: Error) => void>()
  let closed = false

  const transport: JsonlRpcTransport = {
    pid: 1234,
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
    async close(err) {
      if (closed) return
      closed = true
      if (err) {
        for (const listener of closeListeners) listener(err)
      }
    }
  }

  return {
    transport,
    sent,
    receive(record: JsonlRecord) {
      for (const listener of recordListeners) listener(record)
    },
    crash(error: Error) {
      closed = true
      for (const listener of closeListeners) listener(error)
    }
  }
}

async function openStartedSession(
  fake: ReturnType<typeof createFakeTransport>,
  events: ShumiEventPayload[],
  options: { resumeId?: string; cwd?: string } = {}
) {
  const session = new CodexHarnessSession(fake.transport, {
    emit: (payload) => events.push(payload)
  })
  const openPromise = session.open(options)
  fake.receive({ id: fake.sent[0].id, result: {} })
  await new Promise((r) => setTimeout(r, 0))

  const openMethod = options.resumeId ? 'thread/resume' : 'thread/start'
  const openReq = fake.sent.find((r) => r.method === openMethod)!
  return { session, openPromise, openReq }
}

describe('CodexHarnessSession', () => {
  it('syncs effective settings and cwd from thread/start', async () => {
    const fake = createFakeTransport()
    const events: ShumiEventPayload[] = []
    const { session, openPromise, openReq } = await openStartedSession(fake, events, {
      cwd: '/repo'
    })

    fake.receive({
      id: openReq.id,
      result: {
        thread: { id: 'thr_1', cwd: '/repo', turns: [] },
        cwd: '/repo',
        model: 'gpt-5.4',
        reasoningEffort: 'high',
        approvalPolicy: 'on-request',
        sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false }
      }
    })
    await openPromise

    expect(session.nativeSessionId).toBe('thr_1')
    expect(session.cwd).toBe('/repo')
    expect(session.initialStatus).toBe('idle')
    expect(session.getSettings()).toEqual({
      model: 'gpt-5.4',
      effort: 'high',
      values: {
        [CODEX_APPROVAL_KEY]: 'on-request',
        [CODEX_SANDBOX_KEY]: 'workspace-write'
      }
    })
    expect(events[0]).toMatchObject({ type: 'session.started', harness: 'codex', cwd: '/repo' })
  })

  it('resumes native cwd and hydrates history without overriding cwd', async () => {
    const fake = createFakeTransport()
    const events: ShumiEventPayload[] = []
    const { session, openPromise, openReq } = await openStartedSession(fake, events, {
      resumeId: 'thr_hist'
    })

    expect(openReq.params).toEqual({ threadId: 'thr_hist' })

    fake.receive({
      id: openReq.id,
      result: {
        thread: {
          id: 'thr_hist',
          cwd: '/native/project',
          status: { type: 'active' },
          turns: [
            {
              id: 't1',
              status: 'inProgress',
              startedAt: 1000,
              items: [
                { id: 'u1', type: 'userMessage', text: 'fix bug' },
                { id: 'r1', type: 'reasoning', summary: ['thinking...'] },
                {
                  id: 'c1',
                  type: 'commandExecution',
                  command: 'npm test',
                  cwd: '/native/project',
                  aggregatedOutput: 'ok',
                  status: 'completed'
                },
                { id: 'a1', type: 'agentMessage', content: [{ text: 'done' }] }
              ]
            }
          ]
        },
        cwd: '/native/project',
        model: 'gpt-5.4',
        reasoningEffort: 'medium',
        approvalPolicy: 'untrusted',
        sandbox: { type: 'readOnly', networkAccess: false }
      }
    })
    await openPromise

    expect(session.cwd).toBe('/native/project')
    expect(session.initialStatus).toBe('running')
    expect(session.initialHistory).toHaveLength(4)
    expect(session.initialHistory[0]).toMatchObject({ type: 'message', role: 'user' })
    expect(session.initialHistory[2]).toMatchObject({
      type: 'tool',
      tool: { kind: 'command', title: 'npm test', detail: { kind: 'command', output: 'ok' } }
    })
  })

  it('sends turn/start with updated settings, steers while running, falls back on -32600, and interrupts', async () => {
    const fake = createFakeTransport()
    const events: ShumiEventPayload[] = []
    const { session, openPromise, openReq } = await openStartedSession(fake, events, {
      cwd: '/repo'
    })

    fake.receive({
      id: openReq.id,
      result: {
        thread: { id: 'thr_2', cwd: '/repo', turns: [] },
        cwd: '/repo',
        model: 'gpt-5.4',
        reasoningEffort: 'medium',
        approvalPolicy: 'on-request',
        sandbox: { type: 'readOnly', networkAccess: false }
      }
    })
    await openPromise

    await expect(
      session.updateSettings({ values: { [CODEX_APPROVAL_KEY]: 'invalid' } })
    ).rejects.toThrow('Unsupported Codex approvalPolicy')
    await expect(
      session.updateSettings({ values: { [CODEX_SANDBOX_KEY]: 'invalid' } })
    ).rejects.toThrow('Unsupported Codex sandbox mode')

    await session.updateSettings({
      effort: 'high',
      values: {
        [CODEX_APPROVAL_KEY]: 'never',
        [CODEX_SANDBOX_KEY]: 'danger-full-access'
      }
    })

    const sendPromise = session.send('hello')
    await new Promise((r) => setTimeout(r, 0))
    const turnStart = fake.sent.find((r) => r.method === 'turn/start')!
    expect(turnStart.params).toMatchObject({
      threadId: 'thr_2',
      model: 'gpt-5.4',
      effort: 'high',
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'dangerFullAccess' }
    })
    fake.receive({ id: turnStart.id, result: { turn: { id: 'turn_1' } } })
    await sendPromise

    // Steer while active
    const steerPromise = session.send('change plan')
    await new Promise((r) => setTimeout(r, 0))
    const steerReq = fake.sent.find((r) => r.method === 'turn/steer')!
    expect(steerReq.params).toMatchObject({ threadId: 'thr_2', expectedTurnId: 'turn_1' })
    fake.receive({ id: steerReq.id, result: {} })
    await steerPromise

    // Interrupt active turn
    const interruptPromise = session.interrupt()
    await new Promise((r) => setTimeout(r, 0))
    const intReq = fake.sent.find((r) => r.method === 'turn/interrupt')!
    expect(intReq.params).toEqual({ threadId: 'thr_2', turnId: 'turn_1' })
    fake.receive({ id: intReq.id, result: {} })
    await interruptPromise

    // Steer returns -32600 -> automatically falls back to turn/start
    const fallbackPromise = session.send('next turn')
    await new Promise((r) => setTimeout(r, 0))
    const steer2 = fake.sent.filter((r) => r.method === 'turn/steer')[1]!
    fake.receive({ id: steer2.id, error: { code: -32600, message: 'turn ended' } })
    await new Promise((r) => setTimeout(r, 0))
    const turnStart2 = fake.sent.filter((r) => r.method === 'turn/start')[1]!
    expect(turnStart2).toBeDefined()
    fake.receive({ id: turnStart2.id, result: { turn: { id: 'turn_2' } } })
    await fallbackPromise
  })

  it('normalizes streaming notifications, approvals, permissions, MCP, questions, and unexpected close', async () => {
    const fake = createFakeTransport()
    const events: ShumiEventPayload[] = []
    const { session, openPromise, openReq } = await openStartedSession(fake, events, {
      cwd: '/repo'
    })

    fake.receive({
      id: openReq.id,
      result: {
        thread: { id: 'thr_3', cwd: '/repo', turns: [] },
        cwd: '/repo',
        model: 'gpt-5.4',
        reasoningEffort: null,
        approvalPolicy: 'on-request',
        sandbox: { type: 'workspaceWrite' }
      }
    })
    await openPromise

    // Ignore events for another thread
    fake.receive({
      method: 'turn/started',
      params: { threadId: 'other_thread', turn: { id: 'ignored' } }
    })
    expect(events.some((e) => e.type === 'turn.started')).toBe(false)

    // Streaming notifications
    fake.receive({ method: 'turn/started', params: { threadId: 'thr_3', turn: { id: 't1' } } })
    fake.receive({
      method: 'item/started',
      params: { threadId: 'thr_3', item: { id: 'm1', type: 'reasoning', summary: [], content: [] } }
    })
    fake.receive({
      method: 'item/reasoning/summaryPartAdded',
      params: { threadId: 'thr_3', itemId: 'm1', summaryIndex: 0 }
    })
    fake.receive({
      method: 'item/reasoning/textDelta',
      params: { threadId: 'thr_3', itemId: 'm1', delta: 'step1' }
    })
    fake.receive({
      method: 'item/reasoning/summaryPartAdded',
      params: { threadId: 'thr_3', itemId: 'm1', summaryIndex: 1 }
    })
    fake.receive({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thr_3', itemId: 'm1', delta: 'step2' }
    })
    fake.receive({
      method: 'item/agentMessage/delta',
      params: { threadId: 'thr_3', itemId: 'm1', delta: 'answer' }
    })
    fake.receive({
      method: 'item/started',
      params: {
        threadId: 'thr_3',
        item: { id: 'cmd1', type: 'commandExecution', command: 'echo hi', cwd: '/repo' }
      }
    })
    fake.receive({
      method: 'item/commandExecution/outputDelta',
      params: { threadId: 'thr_3', itemId: 'cmd1', delta: 'hi\n' }
    })
    fake.receive({
      method: 'item/fileChange/patchUpdated',
      params: { threadId: 'thr_3', itemId: 'patch1', changes: [{ path: 'a.ts' }] }
    })
    fake.receive({
      method: 'turn/plan/updated',
      params: {
        threadId: 'thr_3',
        turnId: 't1',
        explanation: 'Work through fix',
        plan: [
          { step: 'Inspect', status: 'completed' },
          { step: 'Patch', status: 'inProgress' }
        ]
      }
    })
    fake.receive({
      method: 'turn/plan/updated',
      params: {
        threadId: 'thr_3',
        turnId: 't1',
        explanation: 'Done',
        plan: [
          { step: 'Inspect', status: 'completed' },
          { step: 'Patch', status: 'completed' }
        ]
      }
    })
    fake.receive({
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'thr_3',
        tokenUsage: {
          last: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
          modelContextWindow: 1000
        }
      }
    })
    fake.receive({
      method: 'warning',
      params: { threadId: 'thr_3', message: 'heads up' }
    })

    // Command approval
    fake.receive({
      id: 10,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thr_3', command: ['rm', '-rf', 'tmp'] }
    })
    await session.respond('10', { answers: [{ questionId: 'decision', optionId: 'decline' }] })
    expect(fake.sent.at(-1)).toEqual({ id: 10, result: { decision: 'decline' } })

    // Permissions approval
    fake.receive({
      id: 11,
      method: 'item/permissions/requestApproval',
      params: { threadId: 'thr_3', reason: 'Need network', permissions: { network: true } }
    })
    await session.respond('11', { answers: [{ questionId: 'decision', optionId: 'session' }] })
    expect(fake.sent.at(-1)).toEqual({
      id: 11,
      result: { permissions: { network: true }, scope: 'session' }
    })

    // MCP approval
    fake.receive({
      id: 12,
      method: 'mcpServer/elicitation/request',
      params: {
        threadId: 'thr_3',
        message: 'Run mcp?',
        _meta: { codex_approval_kind: 'mcp_tool_call', persist: ['session'] }
      }
    })
    await session.respond('12', {
      answers: [{ questionId: 'decision', optionId: 'acceptForSession' }]
    })
    expect(fake.sent.at(-1)).toEqual({
      id: 12,
      result: { action: 'accept', content: null, _meta: { persist: 'session' } }
    })

    // User question + answer
    fake.receive({
      id: 13,
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'thr_3',
        title: 'Choose target',
        questions: [
          {
            id: 'q1',
            question: 'Which env?',
            options: [{ label: 'dev' }, { label: 'prod' }]
          }
        ]
      }
    })
    const qEvent = events.find((e) => e.type === 'request.opened' && e.requestId === '13')
    if (!qEvent || qEvent.type !== 'request.opened') {
      throw new Error('Expected request.opened event for request 13')
    }
    const firstOptId = qEvent.questions[0].options[0].id
    await session.respond('13', { answers: [{ questionId: 'q1', optionId: firstOptId }] })
    expect(fake.sent.at(-1)).toEqual({
      id: 13,
      result: { answers: { q1: { answers: ['dev'] } } }
    })

    fake.receive({
      id: 14,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thr_3', command: 'echo cancel-me' }
    })
    fake.receive({
      id: 14,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thr_3', command: 'duplicate' }
    })
    expect(fake.sent.at(-1)).toEqual({
      id: 14,
      error: { code: -32001, message: 'Duplicate request id' }
    })
    await session.respond('14', { answers: [], cancelled: true })
    expect(fake.sent.at(-1)).toEqual({ id: 14, result: { decision: 'cancel' } })

    fake.receive({
      id: 15,
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'thr_3',
        title: 'Cancel me',
        questions: [{ id: 'q2', question: 'Name?', options: [] }]
      }
    })
    await session.respond('15', { answers: [], cancelled: true })
    expect(fake.sent.at(-1)).toEqual({
      id: 15,
      error: { code: -32001, message: 'User cancelled the question' }
    })

    fake.receive({
      id: 16,
      method: 'item/fileChange/requestApproval',
      params: { threadId: 'thr_3', changes: { 'a.ts': 'diff' } }
    })
    fake.receive({
      method: 'serverRequest/resolved',
      params: { threadId: 'thr_3', requestId: 16 }
    })
    expect(events.at(-2)).toEqual({ type: 'request.closed', requestId: '16', outcome: 'expired' })

    fake.receive({
      method: 'turn/completed',
      params: { threadId: 'thr_3', turn: { id: 't1', status: 'completed' } }
    })

    const usageEvent = events.find((e) => e.type === 'usage.updated')
    expect(usageEvent).toEqual({
      type: 'usage.updated',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        contextTokens: 15,
        contextWindow: 1000
      }
    })
    const diagEvent = events.find((e) => e.type === 'diagnostic')
    expect(diagEvent).toEqual({ type: 'diagnostic', level: 'warning', message: 'heads up' })
    const planCompleted = events.find((e) => e.type === 'tool.completed' && e.tool.id === 'plan:t1')
    expect(planCompleted).toMatchObject({
      type: 'tool.completed',
      tool: { id: 'plan:t1', kind: 'todo', title: 'Plan (2/2)', status: 'completed' }
    })
    const activityKinds = events
      .filter(
        (e): e is Extract<ShumiEventPayload, { type: 'activity.updated' }> =>
          e.type === 'activity.updated'
      )
      .map((e) => e.activity?.kind ?? null)
    expect(activityKinds).toContain('thinking')
    expect(activityKinds).toContain('tool')
    expect(activityKinds).toContain('waiting')
    expect(activityKinds.at(-1)).toBeNull()

    const turnDone = events.find((e) => e.type === 'turn.completed')
    expect(turnDone).toEqual({ type: 'turn.completed', turnId: 't1', status: 'completed' })

    fake.crash(new Error('process died'))
    expect(events.at(-1)).toEqual({
      type: 'session.ended',
      reason: 'exited',
      message: 'process died'
    })
  })
})
