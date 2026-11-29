import type { HarnessId } from '../harness'
import type {
  ShumiEvent,
  ShumiHistoryEntry,
  ShumiInput,
  ShumiPromptResponse,
  ShumiSessionOptions
} from './events'

export type StartAgentSessionInput = {
  harness: HarnessId
  cwd: string
  model?: string
  effort?: string
}

export type ResumeAgentSessionInput = StartAgentSessionInput & {
  resumeId: string
}

export type StartAgentSessionResult = {
  sessionId: string
  nativeSessionId: string | null
  history: ShumiHistoryEntry[]
  status: 'idle' | 'running'
}

export type ListAgentSessionsInput = {
  requestId?: string
  harness?: HarnessId
  cwd: string
}

export type AgentSessionSummary = {
  id: string
  harness: HarnessId
  cwd: string
  title: string
  preview: string
  model: string | null
  effort: string | null
  createdAt: number
  updatedAt: number
  messageCount?: number
}

export type AgentSessionsUpdatedEvent = {
  requestId?: string
  cwd: string
  sessions: AgentSessionSummary[]
}

export type ShumiAgentApi = {
  start(input: StartAgentSessionInput): Promise<StartAgentSessionResult>
  resume(input: ResumeAgentSessionInput): Promise<StartAgentSessionResult>
  listSessions(input: ListAgentSessionsInput): Promise<AgentSessionSummary[]>
  onSessionsUpdated(listener: (event: AgentSessionsUpdatedEvent) => void): () => void
  send(sessionId: string, input: ShumiInput): Promise<void>
  cancel(sessionId: string): Promise<void>
  respond(sessionId: string, requestId: string, response: ShumiPromptResponse): Promise<void>
  setOptions(sessionId: string, options: ShumiSessionOptions): Promise<void>
  stop(sessionId: string): Promise<void>
  onEvent(listener: (event: ShumiEvent) => void): () => void
}
