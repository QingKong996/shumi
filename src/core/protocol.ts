import { z } from 'zod'

import type { NativeChatEditFile, NativeChatWebSearchResult } from './vendor/orca-tools'

export type {
  NativeChatEditChangeKind,
  NativeChatEditFile,
  NativeChatEditLine,
  NativeChatEditLineKind,
  NativeChatWebSearchResult
} from './vendor/orca-tools'

export type SessionStatus = 'idle' | 'running' | 'stopping' | 'ended'
export type SessionActivityKind = 'thinking' | 'tool' | 'responding' | 'waiting' | 'compacting'
export type SessionActivity = {
  kind: SessionActivityKind
  label?: string | null
  startedAt?: number
}
export type MessageRole = 'user' | 'assistant' | 'system'
export type ToolStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export type ToolKind =
  | 'command'
  | 'read'
  | 'search'
  | 'list'
  | 'file_change'
  | 'web_search'
  | 'todo'
  | 'image_gen'
  | 'mcp'
  | 'agent'
  | 'generic'

export type ToolFileDiff = NativeChatEditFile

export type ToolTodoStatus = 'pending' | 'in_progress' | 'completed'

export type ToolTodoItem = {
  text: string
  status: ToolTodoStatus
}

export type ToolAgentState = {
  id: string
  status: string
  message?: string | null
}

export type ToolDetail =
  | {
      kind: 'command'
      command: string
      cwd?: string | null
      actions?: string[]
      output?: string
      exitCode?: number | null
    }
  | {
      kind: 'read'
      path: string
      paths?: string[]
      output?: string
    }
  | {
      kind: 'search'
      query?: string | null
      queries?: string[]
      path?: string | null
      paths?: string[]
      output?: string
    }
  | {
      kind: 'list'
      path?: string | null
      paths?: string[]
      output?: string
    }
  | {
      kind: 'file_change'
      files: ToolFileDiff[]
      output?: string
    }
  | {
      kind: 'web_search'
      action?: 'search' | 'open_page' | 'find_in_page'
      query?: string | null
      queries?: string[]
      url?: string | null
      pattern?: string | null
      results?: NativeChatWebSearchResult[]
      output?: string
    }
  | {
      kind: 'todo'
      explanation?: string | null
      items: ToolTodoItem[]
    }
  | {
      kind: 'image_gen'
      prompt?: string | null
      savedPath?: string | null
      statusText?: string | null
      error?: string | null
      output?: string
    }
  | {
      kind: 'mcp'
      server?: string | null
      tool: string
      arguments?: unknown
      output?: string
      error?: string | null
    }
  | {
      kind: 'agent'
      action: string
      prompt?: string | null
      model?: string | null
      reasoningEffort?: string | null
      agentPath?: string | null
      agentThreadId?: string | null
      receiverIds?: string[]
      agents?: ToolAgentState[]
      output?: string
    }
  | {
      kind: 'generic'
      name: string
      input?: unknown
      output?: string
    }

export type ToolCallData = {
  id: string
  kind: ToolKind
  title: string
  subtitle?: string | null
  status: ToolStatus
  durationMs?: number | null
  detail: ToolDetail
}

export type HarnessModelOption = {
  id: string
  name: string
  description?: string
  reasoningEfforts: string[]
  defaultReasoningEffort: string | null
  isDefault: boolean
}

export type SettingChoice = {
  value: string
  label: string
}

export type SettingFieldDescriptor = {
  key: string
  label: string
  group: 'security' | 'general'
  options: SettingChoice[]
  currentValue: string | null
}

export type SessionSettings = {
  model: string | null
  effort: string | null
  values: Record<string, string | null>
}

export type SessionSettingsPatch = {
  model?: string | null
  effort?: string | null
  values?: Record<string, string | null>
}

export type HarnessSnapshot = {
  id: string
  name: string
  available: boolean
  executable: string | null
  version: string | null
  cwd: string | null
  models: HarnessModelOption[]
  currentSettings: SessionSettings
  settingFields: SettingFieldDescriptor[]
  error?: string
}

export type DirectoryEntry = {
  name: string
  path: string
}

export type DirectoryListing = {
  path: string
  parent: string | null
  entries: DirectoryEntry[]
}

export type MessageContentPart =
  { type: 'text'; text: string } | { type: 'reasoning'; text: string }

export type PromptOption = {
  id: string
  label: string
  tone?: 'default' | 'danger'
}

export type PromptQuestion = {
  id: string
  text: string
  options: PromptOption[]
  allowText?: boolean
  multiline?: boolean
  placeholder?: string
  initialValue?: string
}

export type PromptAnswer = {
  questionId: string
  optionId?: string
  text?: string
}

export type PromptResponse = {
  answers: PromptAnswer[]
  cancelled?: boolean
}

export type PendingPromptRequest = {
  requestId: string
  kind: 'approval' | 'question'
  title: string
  detail: string | null
  questions: PromptQuestion[]
}

export type TokenUsage = {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  contextTokens?: number
  contextWindow?: number
}

export type HistoryEntry =
  | {
      type: 'message'
      id: string
      role: MessageRole
      content: MessageContentPart[]
      timestamp?: number
    }
  | {
      type: 'tool'
      tool: ToolCallData
      timestamp?: number
    }

export type ShumiEventPayload =
  | {
      type: 'session.started'
      harness: string
      cwd: string
      settings: SessionSettings
    }
  | {
      type: 'session.settings'
      settings: SessionSettings
    }
  | {
      type: 'session.status'
      status: SessionStatus
    }
  | {
      type: 'activity.updated'
      activity: SessionActivity | null
    }
  | {
      type: 'session.ended'
      reason: 'stopped' | 'failed' | 'exited'
      message?: string
    }
  | {
      type: 'turn.started'
      turnId: string
    }
  | {
      type: 'turn.completed'
      turnId: string
      status: 'completed' | 'failed' | 'cancelled'
      message?: string
    }
  | {
      type: 'message.started'
      messageId: string
      role: MessageRole
      channel?: 'text' | 'reasoning'
    }
  | {
      type: 'message.delta'
      messageId: string
      channel: 'text' | 'reasoning'
      delta: string
    }
  | {
      type: 'message.completed'
      messageId: string
      role: MessageRole
      content: MessageContentPart[]
    }
  | {
      type: 'tool.started'
      tool: ToolCallData
    }
  | {
      type: 'tool.updated'
      tool: ToolCallData
    }
  | {
      type: 'tool.completed'
      tool: ToolCallData
    }
  | {
      type: 'request.opened'
      requestId: string
      kind: 'approval' | 'question'
      title: string
      detail: string | null
      questions: PromptQuestion[]
    }
  | {
      type: 'request.closed'
      requestId: string
      outcome: 'answered' | 'cancelled' | 'expired'
    }
  | {
      type: 'usage.updated'
      usage: TokenUsage
    }
  | {
      type: 'diagnostic'
      level: 'info' | 'warning' | 'error'
      message: string
    }

export type ShumiEvent = {
  id: string
  sessionId: string
  seq: number
  timestamp: number
  payload: ShumiEventPayload
}

export type SessionSummary = {
  id: string
  harness: string
  nativeSessionId: string
  cwd: string
  title: string
  preview: string
  model: string | null
  effort: string | null
  createdAt: number
  updatedAt: number
  active: boolean
  status?: SessionStatus
}

export type SessionSnapshot = {
  sessionId: string
  harness: string
  nativeSessionId: string
  cwd: string
  title: string
  status: SessionStatus
  settings: SessionSettings
  history: HistoryEntry[]
  events: ShumiEvent[]
  pendingRequests: PendingPromptRequest[]
  usage: TokenUsage | null
}

export type WsServerMessage =
  { type: 'session.event'; event: ShumiEvent } | { type: 'session.closed'; sessionId: string }

export const sessionSettingsPatchSchema = z.object({
  model: z.string().nullable().optional(),
  effort: z.string().nullable().optional(),
  values: z.record(z.string(), z.string().nullable()).optional()
})

export const createSessionSchema = z.object({
  harness: z.string().min(1),
  cwd: z.string().min(1),
  settings: sessionSettingsPatchSchema.optional()
})

export const resumeSessionSchema = z.object({
  harness: z.string().min(1),
  resumeId: z.string().min(1),
  cwd: z.string().min(1).optional(),
  settings: sessionSettingsPatchSchema.optional()
})

export const sendMessageSchema = z.object({
  text: z.string().min(1)
})

export const updateSettingsSchema = sessionSettingsPatchSchema

export const promptResponseSchema = z.object({
  requestId: z.string().min(1),
  response: z.object({
    answers: z.array(
      z.object({
        questionId: z.string().min(1),
        optionId: z.string().optional(),
        text: z.string().optional()
      })
    ),
    cancelled: z.boolean().optional()
  })
})

export type CreateSessionInput = z.infer<typeof createSessionSchema>
export type ResumeSessionInput = z.infer<typeof resumeSessionSchema>
export type SendMessageInput = z.infer<typeof sendMessageSchema>
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>
export type SubmitPromptResponseInput = z.infer<typeof promptResponseSchema>
