import type {
  CreateSessionInput,
  HarnessSnapshot,
  PromptResponse,
  ResumeSessionInput,
  SessionSettings,
  SessionSettingsPatch,
  SessionSnapshot,
  SessionSummary,
  ShumiEvent
} from '../protocol'
import type { HarnessInspectParams } from './harness'

export type SessionQuery = {
  harness?: string
  cwd?: string
}

export interface ShumiCore {
  onEvent(listener: (event: ShumiEvent) => void): () => void
  onSessionClosed(listener: (sessionId: string) => void): () => void
  inspectHarnesses(params?: HarnessInspectParams): Promise<HarnessSnapshot[]>
  listActiveSessions(query?: SessionQuery): SessionSummary[]
  discoverSessions(query?: SessionQuery): Promise<SessionSummary[]>
  createSession(input: CreateSessionInput): Promise<SessionSnapshot>
  resumeSession(input: ResumeSessionInput): Promise<SessionSnapshot>
  getSnapshot(sessionId: string): SessionSnapshot | null
  sendMessage(sessionId: string, text: string): Promise<void>
  interrupt(sessionId: string): Promise<void>
  updateSettings(sessionId: string, patch: SessionSettingsPatch): Promise<SessionSettings>
  respond(sessionId: string, requestId: string, response: PromptResponse): Promise<void>
  stopSession(sessionId: string): Promise<void>
  disposeAll(): Promise<void>
}
