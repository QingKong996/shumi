import { describe, expect, it } from 'vitest'

import {
  HarnessRegistry,
  SessionManager,
  type HarnessAdapter,
  type HarnessSession,
  type HarnessSnapshot,
  type SessionSettings,
  type WorkspaceBrowser
} from '../../src/core'
import { createShumiServer } from '../../src/server/app'

function createInMemoryServer() {
  const registry = new HarnessRegistry()
  const adapter: HarnessAdapter = {
    id: 'mock',
    name: 'Mock',
    inspect: async (params): Promise<HarnessSnapshot> => ({
      id: 'mock',
      name: 'Mock',
      available: true,
      executable: '/mock',
      version: '0.1.0',
      cwd: params?.cwd ?? null,
      models: [
        {
          id: 'mock-1',
          name: 'Mock 1',
          reasoningEfforts: ['low', 'high'],
          defaultReasoningEffort: 'low',
          isDefault: true
        }
      ],
      currentSettings: { model: 'mock-1', effort: 'low', values: { safety: 'strict' } },
      settingFields: []
    }),
    listSessions: async () => [
      {
        id: 'hist-1',
        harness: 'mock',
        nativeSessionId: 'hist-1',
        cwd: '/mock/cwd',
        title: 'Legacy',
        preview: 'hello',
        model: 'mock-1',
        effort: 'low',
        createdAt: 100,
        updatedAt: 200,
        active: false
      }
    ],
    openSession: async (input, sink) => {
      let settings: SessionSettings = {
        model: input.settings?.model ?? 'mock-1',
        effort: input.settings?.effort ?? 'low',
        values: { safety: 'strict', ...(input.settings?.values ?? {}) }
      }
      const session: HarnessSession = {
        nativeSessionId: input.resumeId ?? 'nat_1',
        cwd: input.cwd ?? '/mock/cwd',
        initialHistory: [],
        initialStatus: 'idle',
        getSettings: () => settings,
        send: async (text) => {
          sink.emit({ type: 'message.started', messageId: 'u1', role: 'user' })
          sink.emit({
            type: 'message.completed',
            messageId: 'u1',
            role: 'user',
            content: [{ type: 'text', text }]
          })
        },
        interrupt: async () => undefined,
        respond: async () => undefined,
        updateSettings: async (patch) => {
          settings = {
            model: patch.model ?? settings.model,
            effort: patch.effort ?? settings.effort,
            values: { ...settings.values, ...(patch.values ?? {}) }
          }
          sink.emit({ type: 'session.settings', settings })
          return settings
        },
        stop: async () => undefined
      }
      return session
    }
  }
  registry.register(adapter)
  const core = new SessionManager(registry)
  const workspaceBrowser: WorkspaceBrowser = {
    listRoots: () => [{ name: 'Mock', path: '/mock/cwd' }],
    listDirectory: (targetPath) => {
      if (targetPath === '/forbidden') {
        throw new Error('Not a directory: /forbidden')
      }
      return {
        path: targetPath ?? '/mock/cwd',
        parent: '/mock',
        entries: [{ name: 'sub', path: '/mock/cwd/sub' }]
      }
    }
  }
  return createShumiServer({ core, workspaceBrowser })
}

describe('HTTP REST API', () => {
  it('handles harness inspection, workspace browsing, validation errors, and full session lifecycle', async () => {
    const { app } = createInMemoryServer()

    const health = await app.request('/api/health')
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ status: 'ok' })

    const harnesses = await app.request('/api/harnesses?cwd=%2Frepo&refresh=true')
    expect(harnesses.status).toBe(200)
    expect(await harnesses.json()).toMatchObject([{ id: 'mock', cwd: '/repo' }])

    const roots = await app.request('/api/fs/roots')
    expect(roots.status).toBe(200)
    expect(await roots.json()).toEqual([{ name: 'Mock', path: '/mock/cwd' }])

    const dirOk = await app.request('/api/fs/list?path=%2Fmock%2Fcwd')
    expect(dirOk.status).toBe(200)
    expect(await dirOk.json()).toEqual({
      path: '/mock/cwd',
      parent: '/mock',
      entries: [{ name: 'sub', path: '/mock/cwd/sub' }]
    })

    const dirErr = await app.request('/api/fs/list?path=%2Fforbidden')
    expect(dirErr.status).toBe(400)
    expect(await dirErr.json()).toEqual({ error: 'Not a directory: /forbidden' })

    const discovered = await app.request('/api/sessions/discover?harness=mock')
    expect(discovered.status).toBe(200)
    expect(await discovered.json()).toMatchObject([{ nativeSessionId: 'hist-1', title: 'Legacy' }])

    const badCreate = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ harness: '' })
    })
    expect(badCreate.status).toBe(400)

    const badResume = await app.request('/api/sessions/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ harness: 'mock', resumeId: '' })
    })
    expect(badResume.status).toBe(400)

    const createdRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ harness: 'mock', cwd: '/mock/cwd' })
    })
    expect(createdRes.status).toBe(200)
    const created = (await createdRes.json()) as { sessionId: string }

    const activeList = await app.request('/api/sessions?harness=mock')
    expect(activeList.status).toBe(200)
    expect(await activeList.json()).toMatchObject([{ id: created.sessionId, active: true }])

    const missingRes = await app.request('/api/sessions/does-not-exist')
    expect(missingRes.status).toBe(404)

    const badMsg = await app.request(`/api/sessions/${created.sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '' })
    })
    expect(badMsg.status).toBe(400)

    const sendRes = await app.request(`/api/sessions/${created.sessionId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'ping' })
    })
    expect(sendRes.status).toBe(200)

    const badSettings = await app.request(`/api/sessions/${created.sessionId}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 123 })
    })
    expect(badSettings.status).toBe(400)

    const settingsRes = await app.request(`/api/sessions/${created.sessionId}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ effort: 'high' })
    })
    expect(settingsRes.status).toBe(200)
    expect(await settingsRes.json()).toMatchObject({ effort: 'high' })

    const badRespond = await app.request(`/api/sessions/${created.sessionId}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: '', response: { answers: [] } })
    })
    expect(badRespond.status).toBe(400)

    const intRes = await app.request(`/api/sessions/${created.sessionId}/interrupt`, {
      method: 'POST'
    })
    expect(intRes.status).toBe(200)

    const stopRes = await app.request(`/api/sessions/${created.sessionId}/stop`, {
      method: 'POST'
    })
    expect(stopRes.status).toBe(200)

    const afterStop = await app.request(`/api/sessions/${created.sessionId}`)
    expect(afterStop.status).toBe(404)
  })
})
