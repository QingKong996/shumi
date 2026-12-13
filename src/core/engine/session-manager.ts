import type { HarnessInspectParams, HarnessRegistryPort, HarnessSession } from '../ports/harness'
import { noopLogger, type CoreLogger } from '../ports/logger'
import type { SessionQuery, ShumiCore } from '../ports/runtime'
import type {
  CreateSessionInput,
  HarnessSnapshot,
  HistoryEntry,
  PendingPromptRequest,
  PromptResponse,
  ResumeSessionInput,
  SessionSettings,
  SessionSettingsPatch,
  SessionSnapshot,
  SessionStatus,
  SessionSummary,
  ShumiEvent,
  ShumiEventPayload,
  TokenUsage
} from '../protocol'
import { cloneSettings } from '../session-state'

export type SessionManagerOptions = {
  logger?: CoreLogger
  caseInsensitivePaths?: boolean
}

type ManagedSession = {
  sessionId: string
  harness: string
  handle: HarnessSession
  title: string
  status: SessionStatus
  settings: SessionSettings
  history: HistoryEntry[]
  events: ShumiEvent[]
  pendingRequests: Map<string, PendingPromptRequest>
  usage: TokenUsage | null
  seq: number
  createdAt: number
  updatedAt: number
}

function createId(): string {
  return crypto.randomUUID()
}

function detectWindowsHost(): boolean {
  const proc = (globalThis as { process?: { platform?: string } }).process
  return proc?.platform === 'win32'
}

export class SessionManager implements ShumiCore {
  private readonly sessions = new Map<string, ManagedSession>()
  private readonly eventListeners = new Set<(event: ShumiEvent) => void>()
  private readonly closeListeners = new Set<(sessionId: string) => void>()
  private readonly logger: CoreLogger
  private readonly caseInsensitivePaths: boolean

  constructor(
    private readonly registry: HarnessRegistryPort,
    options: SessionManagerOptions = {}
  ) {
    this.logger = options.logger ?? noopLogger
    this.caseInsensitivePaths = options.caseInsensitivePaths ?? detectWindowsHost()
  }

  onEvent(listener: (event: ShumiEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  onSessionClosed(listener: (sessionId: string) => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  async inspectHarnesses(params?: HarnessInspectParams): Promise<HarnessSnapshot[]> {
    const adapters = this.registry.list()
    return Promise.all(adapters.map((adapter) => adapter.inspect(params)))
  }

  listActiveSessions(query: SessionQuery = {}): SessionSummary[] {
    const items: SessionSummary[] = []
    for (const active of this.sessions.values()) {
      if (query.harness && active.harness !== query.harness) continue
      if (query.cwd && !this.samePath(active.handle.cwd, query.cwd)) continue

      items.push({
        id: active.sessionId,
        harness: active.harness,
        nativeSessionId: active.handle.nativeSessionId,
        cwd: active.handle.cwd,
        title: active.title,
        preview: '',
        model: active.settings.model,
        effort: active.settings.effort,
        createdAt: active.createdAt,
        updatedAt: active.updatedAt,
        active: active.status !== 'ended',
        status: active.status
      })
    }
    return items.sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async discoverSessions(query: SessionQuery = {}): Promise<SessionSummary[]> {
    const adapters = query.harness ? [this.registry.require(query.harness)] : this.registry.list()

    const results = await Promise.all(
      adapters.map((adapter) =>
        adapter.listSessions(query.cwd ? { cwd: query.cwd } : {}).catch((err) => {
          this.logger.warn({ err, harness: adapter.id }, 'Failed to discover harness sessions')
          return [] as SessionSummary[]
        })
      )
    )

    const merged = new Map<string, SessionSummary>()

    for (const list of results) {
      for (const item of list) {
        merged.set(`${item.harness}:${item.nativeSessionId}`, item)
      }
    }

    for (const active of this.sessions.values()) {
      if (query.harness && active.harness !== query.harness) continue
      if (query.cwd && !this.samePath(active.handle.cwd, query.cwd)) continue

      const key = `${active.harness}:${active.handle.nativeSessionId}`
      const existing = merged.get(key)
      merged.set(key, {
        id: active.sessionId,
        harness: active.harness,
        nativeSessionId: active.handle.nativeSessionId,
        cwd: active.handle.cwd,
        title: existing?.title || active.title,
        preview: existing?.preview || '',
        model: active.settings.model,
        effort: active.settings.effort,
        createdAt: existing?.createdAt || active.createdAt,
        updatedAt: Math.max(existing?.updatedAt ?? 0, active.updatedAt),
        active: active.status !== 'ended',
        status: active.status
      })
    }

    return [...merged.values()].sort((left, right) => right.updatedAt - left.updatedAt)
  }

  async createSession(input: CreateSessionInput): Promise<SessionSnapshot> {
    const adapter = this.registry.require(input.harness)
    const sessionId = createId()
    const buffered: ShumiEventPayload[] = []
    let managed: ManagedSession | null = null

    const handle = await adapter.openSession(
      { cwd: input.cwd, settings: input.settings },
      {
        emit: (payload) => {
          if (managed) {
            this.recordEvent(managed, payload)
          } else {
            buffered.push(payload)
          }
        }
      }
    )

    const now = Date.now()
    managed = {
      sessionId,
      harness: adapter.id,
      handle,
      title: 'New session',
      status: handle.initialStatus,
      settings: cloneSettings(handle.getSettings()),
      history: handle.initialHistory,
      events: [],
      pendingRequests: new Map(),
      usage: null,
      seq: 0,
      createdAt: now,
      updatedAt: now
    }
    this.sessions.set(sessionId, managed)

    for (const payload of buffered) {
      this.recordEvent(managed, payload)
    }

    this.logger.info(
      { sessionId, harness: adapter.id, cwd: handle.cwd, nativeSessionId: handle.nativeSessionId },
      'Session started'
    )

    return this.toSnapshot(managed)
  }

  async resumeSession(input: ResumeSessionInput): Promise<SessionSnapshot> {
    const existing = this.findActiveByNativeId(input.harness, input.resumeId)
    if (existing && existing.status !== 'ended') {
      if (input.settings) {
        await this.updateSettings(existing.sessionId, input.settings)
      }
      return this.toSnapshot(existing)
    }

    const adapter = this.registry.require(input.harness)
    const sessionId = createId()
    const buffered: ShumiEventPayload[] = []
    let managed: ManagedSession | null = null

    const handle = await adapter.openSession(
      {
        resumeId: input.resumeId,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        settings: input.settings
      },
      {
        emit: (payload) => {
          if (managed) {
            this.recordEvent(managed, payload)
          } else {
            buffered.push(payload)
          }
        }
      }
    )

    const now = Date.now()
    const firstUserText = extractFirstUserText(handle.initialHistory)
    managed = {
      sessionId,
      harness: adapter.id,
      handle,
      title: firstUserText || handle.nativeSessionId,
      status: handle.initialStatus,
      settings: cloneSettings(handle.getSettings()),
      history: handle.initialHistory,
      events: [],
      pendingRequests: new Map(),
      usage: null,
      seq: 0,
      createdAt: now,
      updatedAt: now
    }
    this.sessions.set(sessionId, managed)

    for (const payload of buffered) {
      this.recordEvent(managed, payload)
    }

    this.logger.info(
      { sessionId, harness: adapter.id, cwd: handle.cwd, nativeSessionId: handle.nativeSessionId },
      'Session resumed'
    )

    return this.toSnapshot(managed)
  }

  getSnapshot(sessionId: string): SessionSnapshot | null {
    const managed = this.sessions.get(sessionId)
    return managed ? this.toSnapshot(managed) : null
  }

  async sendMessage(sessionId: string, text: string): Promise<void> {
    const managed = this.requireSession(sessionId)
    if (managed.title === 'New session' && text.trim().length > 0) {
      managed.title = text.trim().slice(0, 80)
    }
    managed.updatedAt = Date.now()
    await managed.handle.send(text)
  }

  async interrupt(sessionId: string): Promise<void> {
    const managed = this.requireSession(sessionId)
    await managed.handle.interrupt()
  }

  async updateSettings(sessionId: string, patch: SessionSettingsPatch): Promise<SessionSettings> {
    const managed = this.requireSession(sessionId)
    const next = await managed.handle.updateSettings(patch)
    managed.settings = cloneSettings(next)
    managed.updatedAt = Date.now()
    return cloneSettings(next)
  }

  async respond(sessionId: string, requestId: string, response: PromptResponse): Promise<void> {
    const managed = this.requireSession(sessionId)
    await managed.handle.respond(requestId, response)
  }

  async stopSession(sessionId: string): Promise<void> {
    const managed = this.sessions.get(sessionId)
    if (!managed) return

    this.sessions.delete(sessionId)
    try {
      await managed.handle.stop()
    } finally {
      for (const listener of this.closeListeners) {
        listener(sessionId)
      }
      this.logger.info({ sessionId }, 'Session stopped')
    }
  }

  async disposeAll(): Promise<void> {
    const ids = [...this.sessions.keys()]
    await Promise.allSettled(ids.map((id) => this.stopSession(id)))
  }

  private samePath(left: string, right: string): boolean {
    const normLeft = left.replace(/[\\/]+$/, '')
    const normRight = right.replace(/[\\/]+$/, '')
    return this.caseInsensitivePaths
      ? normLeft.toLowerCase() === normRight.toLowerCase()
      : normLeft === normRight
  }

  private findActiveByNativeId(harness: string, nativeSessionId: string): ManagedSession | null {
    for (const session of this.sessions.values()) {
      if (session.harness === harness && session.handle.nativeSessionId === nativeSessionId) {
        return session
      }
    }
    return null
  }

  private requireSession(sessionId: string): ManagedSession {
    const managed = this.sessions.get(sessionId)
    if (!managed) {
      throw new Error(`Session not found: ${sessionId}`)
    }
    return managed
  }

  private recordEvent(managed: ManagedSession, payload: ShumiEventPayload): void {
    const event: ShumiEvent = {
      id: createId(),
      sessionId: managed.sessionId,
      seq: ++managed.seq,
      timestamp: Date.now(),
      payload
    }

    managed.events.push(event)
    managed.updatedAt = event.timestamp

    switch (payload.type) {
      case 'session.started':
      case 'session.settings':
        managed.settings = cloneSettings(payload.settings)
        break
      case 'session.status':
        managed.status = payload.status
        break
      case 'turn.started':
        managed.status = 'running'
        break
      case 'turn.completed':
        managed.status = 'idle'
        break
      case 'session.ended':
        managed.status = 'ended'
        managed.pendingRequests.clear()
        break
      case 'request.opened':
        managed.pendingRequests.set(payload.requestId, {
          requestId: payload.requestId,
          kind: payload.kind,
          title: payload.title,
          detail: payload.detail,
          questions: payload.questions
        })
        break
      case 'request.closed':
        managed.pendingRequests.delete(payload.requestId)
        break
      case 'usage.updated':
        managed.usage = { ...(managed.usage ?? {}), ...payload.usage }
        break
    }

    for (const listener of this.eventListeners) {
      listener(event)
    }
  }

  private toSnapshot(managed: ManagedSession): SessionSnapshot {
    return {
      sessionId: managed.sessionId,
      harness: managed.harness,
      nativeSessionId: managed.handle.nativeSessionId,
      cwd: managed.handle.cwd,
      title: managed.title,
      status: managed.status,
      settings: cloneSettings(managed.settings),
      history: managed.history,
      events: [...managed.events],
      pendingRequests: [...managed.pendingRequests.values()],
      usage: managed.usage ? { ...managed.usage } : null
    }
  }
}

function extractFirstUserText(history: HistoryEntry[]): string | null {
  for (const entry of history) {
    if (entry.type !== 'message' || entry.role !== 'user') continue
    const textPart = entry.content.find((part) => part.type === 'text' && part.text.trim())
    if (textPart) {
      return textPart.text.trim().slice(0, 80)
    }
  }
  return null
}
