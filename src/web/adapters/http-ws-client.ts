import type { ShumiClient } from '@core/ports'
import type {
  CreateSessionInput,
  DirectoryEntry,
  DirectoryListing,
  HarnessSnapshot,
  PromptResponse,
  ResumeSessionInput,
  SessionSettings,
  SessionSettingsPatch,
  SessionSnapshot,
  SessionSummary,
  WsServerMessage
} from '@core/protocol'

export type HttpWsShumiClientOptions = {
  baseUrl?: string
  wsUrl?: string
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {})
    }
  })

  if (!response.ok) {
    let message = response.statusText
    try {
      const data = (await response.json()) as { error?: string }
      if (data.error) message = data.error
    } catch {
      const text = await response.text().catch(() => '')
      if (text) message = text
    }
    throw new Error(message || `HTTP ${response.status}`)
  }

  return response.json() as Promise<T>
}

export function createHttpWsShumiClient(options: HttpWsShumiClientOptions = {}): ShumiClient {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
  const apiUrl = (path: string): string => `${baseUrl}${path}`

  return {
    inspectHarnesses(params = {}): Promise<HarnessSnapshot[]> {
      const query = new URLSearchParams()
      if (params.cwd) query.set('cwd', params.cwd)
      if (params.refresh) query.set('refresh', 'true')
      const suffix = query.toString() ? `?${query.toString()}` : ''
      return requestJson<HarnessSnapshot[]>(apiUrl(`/api/harnesses${suffix}`))
    },

    listFsRoots(): Promise<DirectoryEntry[]> {
      return requestJson<DirectoryEntry[]>(apiUrl('/api/fs/roots'))
    },

    listFsDir(path?: string): Promise<DirectoryListing> {
      const suffix = path ? `?path=${encodeURIComponent(path)}` : ''
      return requestJson<DirectoryListing>(apiUrl(`/api/fs/list${suffix}`))
    },

    listActiveSessions(params = {}): Promise<SessionSummary[]> {
      const query = new URLSearchParams()
      if (params.harness) query.set('harness', params.harness)
      if (params.cwd) query.set('cwd', params.cwd)
      const suffix = query.toString() ? `?${query.toString()}` : ''
      return requestJson<SessionSummary[]>(apiUrl(`/api/sessions${suffix}`))
    },

    discoverSessions(params = {}): Promise<SessionSummary[]> {
      const query = new URLSearchParams()
      if (params.harness) query.set('harness', params.harness)
      if (params.cwd) query.set('cwd', params.cwd)
      const suffix = query.toString() ? `?${query.toString()}` : ''
      return requestJson<SessionSummary[]>(apiUrl(`/api/sessions/discover${suffix}`))
    },

    createSession(input: CreateSessionInput): Promise<SessionSnapshot> {
      return requestJson<SessionSnapshot>(apiUrl('/api/sessions'), {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },

    resumeSession(input: ResumeSessionInput): Promise<SessionSnapshot> {
      return requestJson<SessionSnapshot>(apiUrl('/api/sessions/resume'), {
        method: 'POST',
        body: JSON.stringify(input)
      })
    },

    getSession(sessionId: string): Promise<SessionSnapshot> {
      return requestJson<SessionSnapshot>(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}`))
    },

    sendMessage(sessionId: string, text: string): Promise<void> {
      return requestJson(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/messages`), {
        method: 'POST',
        body: JSON.stringify({ text })
      }).then(() => undefined)
    },

    interrupt(sessionId: string): Promise<void> {
      return requestJson(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/interrupt`), {
        method: 'POST'
      }).then(() => undefined)
    },

    updateSettings(sessionId: string, patch: SessionSettingsPatch): Promise<SessionSettings> {
      return requestJson<SessionSettings>(
        apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/settings`),
        {
          method: 'POST',
          body: JSON.stringify(patch)
        }
      )
    },

    respond(sessionId: string, requestId: string, response: PromptResponse): Promise<void> {
      return requestJson(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/respond`), {
        method: 'POST',
        body: JSON.stringify({ requestId, response })
      }).then(() => undefined)
    },

    stopSession(sessionId: string): Promise<void> {
      return requestJson(apiUrl(`/api/sessions/${encodeURIComponent(sessionId)}/stop`), {
        method: 'POST'
      }).then(() => undefined)
    },

    subscribeEvents(onMessage: (message: WsServerMessage) => void): () => void {
      let ws: WebSocket | null = null
      let disposed = false
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null

      const resolveWsUrl = (): string => {
        if (options.wsUrl) return options.wsUrl
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
        return `${proto}//${window.location.host}/ws`
      }

      const connect = (): void => {
        if (disposed) return
        ws = new WebSocket(resolveWsUrl())

        ws.onmessage = (event) => {
          try {
            const parsed = JSON.parse(String(event.data)) as WsServerMessage
            onMessage(parsed)
          } catch {
            // Ignore malformed server frame
          }
        }

        ws.onclose = () => {
          if (disposed) return
          reconnectTimer = setTimeout(connect, 1500)
        }

        ws.onerror = () => {
          ws?.close()
        }
      }

      connect()

      return () => {
        disposed = true
        if (reconnectTimer) clearTimeout(reconnectTimer)
        ws?.close()
      }
    }
  }
}
