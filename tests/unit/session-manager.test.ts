import { describe, expect, it, vi } from 'vitest'

import {
  HarnessRegistry,
  SessionManager,
  type HarnessAdapter,
  type HarnessSession,
  type HarnessSnapshot,
  type HistoryEntry,
  type OpenHarnessSessionInput,
  type PromptResponse,
  type SessionEventSink,
  type SessionSettings,
  type SessionSettingsPatch,
  type SessionSummary,
  type ShumiEvent
} from '../../src/core'

function createFakeAdapter(historySummaries: SessionSummary[] = []) {
  let counter = 0
  const openCalls: OpenHarnessSessionInput[] = []
  const handles: Array<{
    session: HarnessSession
    sink: SessionEventSink
    stopSpy: ReturnType<typeof vi.fn>
    interruptSpy: ReturnType<typeof vi.fn>
    sendSpy: ReturnType<typeof vi.fn>
    respondSpy: ReturnType<typeof vi.fn>
  }> = []

  const adapter: HarnessAdapter = {
    id: 'fake',
    name: 'Fake',
    inspect: async (params): Promise<HarnessSnapshot> => ({
      id: 'fake',
      name: 'Fake',
      available: true,
      executable: '/bin/fake',
      version: '1.0.0',
      cwd: params?.cwd ?? null,
      models: [
        {
          id: 'm1',
          name: 'Model 1',
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'low',
          isDefault: true
        }
      ],
      currentSettings: { model: 'm1', effort: 'low', values: { security: 'safe' } },
      settingFields: [
        {
          key: 'security',
          label: 'Security',
          group: 'security',
          options: [
            { value: 'safe', label: 'Safe' },
            { value: 'open', label: 'Open' }
          ],
          currentValue: 'safe'
        }
      ]
    }),
    listSessions: async (query) =>
      query?.cwd
        ? historySummaries.filter((s) => s.cwd.toLowerCase() === query.cwd!.toLowerCase())
        : historySummaries,
    openSession: async (input, sink) => {
      openCalls.push(input)
      const nativeId = input.resumeId ?? `native_${++counter}`
      const cwd = input.cwd ?? '/native/dir'
      let settings: SessionSettings = {
        model: input.settings?.model ?? 'm1',
        effort: input.settings?.effort ?? 'low',
        values: { security: 'safe', ...(input.settings?.values ?? {}) }
      }
      const initialHistory: HistoryEntry[] = input.resumeId
        ? [{ type: 'message', id: 'h1', role: 'user', content: [{ type: 'text', text: 'first' }] }]
        : []

      const sendSpy = vi.fn(async (_text: string) => undefined)
      const interruptSpy = vi.fn(async () => undefined)
      const respondSpy = vi.fn(async (_reqId: string, _resp: PromptResponse) => undefined)
      const stopSpy = vi.fn(async () => {
        sink.emit({ type: 'session.ended', reason: 'stopped' })
      })

      const session: HarnessSession = {
        nativeSessionId: nativeId,
        cwd,
        initialHistory,
        initialStatus: 'idle',
        getSettings: () => ({ ...settings, values: { ...settings.values } }),
        send: sendSpy,
        interrupt: interruptSpy,
        respond: respondSpy,
        updateSettings: async (patch: SessionSettingsPatch) => {
          settings = {
            model: patch.model !== undefined ? patch.model : settings.model,
            effort: patch.effort !== undefined ? patch.effort : settings.effort,
            values: { ...settings.values, ...(patch.values ?? {}) }
          }
          sink.emit({ type: 'session.settings', settings })
          return settings
        },
        stop: stopSpy
      }

      sink.emit({ type: 'session.started', harness: 'fake', cwd, settings })
      handles.push({ session, sink, stopSpy, interruptSpy, sendSpy, respondSpy })
      return session
    }
  }

  return { adapter, openCalls, handles }
}

describe('SessionManager', () => {
  it('creates sessions, buffers events with monotonic seq, updates title and settings, and stops cleanly', async () => {
    const registry = new HarnessRegistry()
    const fake = createFakeAdapter()
    registry.register(fake.adapter)

    const manager = new SessionManager(registry)
    const received: ShumiEvent[] = []
    const closed: string[] = []
    manager.onEvent((e) => received.push(e))
    manager.onSessionClosed((id) => closed.push(id))

    const created = await manager.createSession({ harness: 'fake', cwd: '/proj' })
    expect(created.title).toBe('New session')
    expect(created.events).toHaveLength(1)
    expect(created.events[0].seq).toBe(1)

    await manager.sendMessage(created.sessionId, 'Build feature X')
    expect(fake.handles[0].sendSpy).toHaveBeenCalledWith('Build feature X')
    expect(manager.getSnapshot(created.sessionId)?.title).toBe('Build feature X')

    const updated = await manager.updateSettings(created.sessionId, {
      effort: 'high',
      values: { security: 'open' }
    })
    expect(updated).toEqual({ model: 'm1', effort: 'high', values: { security: 'open' } })

    fake.handles[0].sink.emit({
      type: 'request.opened',
      requestId: 'req_1',
      kind: 'approval',
      title: 'Run?',
      detail: 'ls',
      questions: [{ id: 'decision', text: 'Run?', options: [{ id: 'ok', label: 'OK' }] }]
    })
    expect(manager.getSnapshot(created.sessionId)?.pendingRequests).toHaveLength(1)

    await manager.respond(created.sessionId, 'req_1', {
      answers: [{ questionId: 'decision', optionId: 'ok' }]
    })
    expect(fake.handles[0].respondSpy).toHaveBeenCalledTimes(1)

    await manager.interrupt(created.sessionId)
    expect(fake.handles[0].interruptSpy).toHaveBeenCalledTimes(1)

    await manager.stopSession(created.sessionId)
    expect(manager.getSnapshot(created.sessionId)).toBeNull()
    expect(closed).toEqual([created.sessionId])
    expect(received.map((e) => e.seq)).toEqual([1, 2, 3, 4])
  })

  it('reuses active session on duplicate resume and merges active status into listSessions', async () => {
    const registry = new HarnessRegistry()
    const fake = createFakeAdapter([
      {
        id: 'old_1',
        harness: 'fake',
        nativeSessionId: 'old_1',
        cwd: '/native/dir',
        title: 'Old chat',
        preview: 'first',
        model: 'm1',
        effort: 'low',
        createdAt: 100,
        updatedAt: 200,
        active: false
      }
    ])
    registry.register(fake.adapter)

    const manager = new SessionManager(registry)
    const snap1 = await manager.resumeSession({ harness: 'fake', resumeId: 'old_1' })
    const snap2 = await manager.resumeSession({ harness: 'fake', resumeId: 'old_1' })

    expect(snap1.sessionId).toBe(snap2.sessionId)
    expect(fake.openCalls).toHaveLength(1)
    expect(fake.openCalls[0].cwd).toBeUndefined()

    const activeOnly = manager.listActiveSessions()
    expect(activeOnly).toHaveLength(1)
    expect(activeOnly[0]).toMatchObject({
      id: snap1.sessionId,
      nativeSessionId: 'old_1',
      active: true
    })

    const discovered = await manager.discoverSessions()
    expect(discovered).toHaveLength(1)
    expect(discovered[0]).toMatchObject({
      id: snap1.sessionId,
      nativeSessionId: 'old_1',
      active: true,
      title: 'Old chat'
    })

    await manager.disposeAll()
    expect(manager.getSnapshot(snap1.sessionId)).toBeNull()
  })
})
