import type {
  HarnessSnapshot,
  HistoryEntry,
  PromptResponse,
  SessionSettings,
  SessionSettingsPatch,
  SessionStatus,
  SessionSummary,
  ShumiEventPayload
} from '../protocol'

export type HarnessInspectParams = {
  cwd?: string
  refresh?: boolean
}

export type ListHarnessSessionsQuery = {
  cwd?: string
}

export type OpenHarnessSessionInput = {
  cwd?: string
  resumeId?: string
  settings?: SessionSettingsPatch
}

export type SessionEventSink = {
  emit(payload: ShumiEventPayload): void
}

export interface HarnessSession {
  readonly nativeSessionId: string
  readonly cwd: string
  readonly initialHistory: HistoryEntry[]
  readonly initialStatus: SessionStatus
  getSettings(): SessionSettings
  send(text: string): Promise<void>
  interrupt(): Promise<void>
  respond(requestId: string, response: PromptResponse): Promise<void>
  updateSettings(patch: SessionSettingsPatch): Promise<SessionSettings>
  stop(): Promise<void>
}

export interface HarnessAdapter {
  readonly id: string
  readonly name: string
  inspect(params?: HarnessInspectParams): Promise<HarnessSnapshot>
  listSessions(query?: ListHarnessSessionsQuery): Promise<SessionSummary[]>
  openSession(input: OpenHarnessSessionInput, sink: SessionEventSink): Promise<HarnessSession>
}

export interface HarnessRegistryPort {
  register(adapter: HarnessAdapter): void
  get(id: string): HarnessAdapter | undefined
  require(id: string): HarnessAdapter
  list(): HarnessAdapter[]
}
