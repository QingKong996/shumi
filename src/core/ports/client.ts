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
} from '../protocol'
import type { HarnessInspectParams } from './harness'
import type { SessionQuery } from './runtime'

export interface ShumiClient {
  inspectHarnesses(params?: HarnessInspectParams): Promise<HarnessSnapshot[]>
  listFsRoots(): Promise<DirectoryEntry[]>
  listFsDir(path?: string): Promise<DirectoryListing>
  listActiveSessions(query?: SessionQuery): Promise<SessionSummary[]>
  discoverSessions(query?: SessionQuery): Promise<SessionSummary[]>
  createSession(input: CreateSessionInput): Promise<SessionSnapshot>
  resumeSession(input: ResumeSessionInput): Promise<SessionSnapshot>
  getSession(sessionId: string): Promise<SessionSnapshot>
  sendMessage(sessionId: string, text: string): Promise<void>
  interrupt(sessionId: string): Promise<void>
  updateSettings(sessionId: string, patch: SessionSettingsPatch): Promise<SessionSettings>
  respond(sessionId: string, requestId: string, response: PromptResponse): Promise<void>
  stopSession(sessionId: string): Promise<void>
  subscribeEvents(onMessage: (message: WsServerMessage) => void): () => void
}
