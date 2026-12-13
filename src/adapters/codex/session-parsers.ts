import type {
  HistoryEntry,
  MessageRole,
  PromptOption,
  PromptQuestion,
  PromptResponse,
  TokenUsage
} from '../../core'
import type { JsonlRecord } from './jsonl-rpc'
import { readNumber, readRecord, readString } from './protocol-helpers'
import {
  classifyCodexNonMessageItem,
  codexItemToolStatus,
  normalizeCodexTool
} from './tool-normalizer'

export type CodexTurnStatus = 'completed' | 'failed' | 'cancelled'

export type PendingServerRequest = {
  id: string | number
  method: string
  kind: 'approval' | 'question' | 'mcp-approval' | 'permissions-approval'
  questions: PromptQuestion[]
  optionAnswers: Map<string, string>
  requestedPermissions?: unknown
}

export type ServerReply = { result: unknown } | { error: { code: number; message: string } }

const APPROVAL_DECISIONS = ['accept', 'acceptForSession', 'decline', 'cancel'] as const
const MCP_APPROVAL_DECISIONS = ['accept', 'acceptForSession', 'cancel'] as const
export const PERMISSION_DECISIONS = ['turn', 'session', 'deny'] as const

const APPROVAL_LABELS: Record<string, string> = {
  accept: 'Allow',
  acceptForSession: 'Allow for session',
  decline: 'Deny',
  cancel: 'Stop'
}

export const MCP_APPROVAL_LABELS: Record<string, string> = {
  accept: 'Allow',
  acceptForSession: 'Allow for session',
  cancel: 'Deny'
}

export const PERMISSION_LABELS: Record<string, string> = {
  turn: 'Allow once',
  session: 'Allow for session',
  deny: 'Deny'
}

export function codexServerReply(
  pending: PendingServerRequest,
  response: PromptResponse
): ServerReply {
  if (response.cancelled) {
    if (pending.kind === 'question') {
      return { error: { code: -32001, message: 'User cancelled the question' } }
    }
    if (pending.kind === 'mcp-approval') {
      return {
        result: {
          action: 'cancel',
          content: null,
          _meta: { codex_approval_cancellation_reason: 'user' }
        }
      }
    }
    if (pending.kind === 'permissions-approval') {
      return { result: { permissions: {}, scope: 'turn' } }
    }
    return { result: { decision: 'cancel' } }
  }

  if (pending.kind === 'question') {
    const answers: Record<string, { answers: string[] }> = {}
    for (const question of pending.questions) {
      const answer = response.answers.find((entry) => entry.questionId === question.id)
      if (!answer) {
        throw new Error(`Question ${question.id} requires an answer`)
      }
      const value = answer.optionId
        ? (pending.optionAnswers.get(answer.optionId) ?? null)
        : (answer.text ?? null)
      if (!value) {
        throw new Error(`Question ${question.id} requires a non-empty answer`)
      }
      answers[question.id] = { answers: [value] }
    }
    return { result: { answers } }
  }

  const answer = response.answers[0]
  const decision = answer?.optionId ?? answer?.text
  if (!decision) {
    throw new Error('Approval requires a decision')
  }

  if (pending.kind === 'permissions-approval') {
    if (decision === 'turn' || decision === 'session') {
      return { result: { permissions: pending.requestedPermissions ?? {}, scope: decision } }
    }
    return { result: { permissions: {}, scope: 'turn' } }
  }

  const offered = pending.questions[0]?.options.some((option) => option.id === decision)
  if (!offered) {
    throw new Error(`Unexpected approval decision: ${decision}`)
  }

  if (pending.kind === 'mcp-approval') {
    return {
      result: {
        action: decision === 'cancel' ? 'cancel' : 'accept',
        content: null,
        _meta: decision === 'acceptForSession' ? { persist: 'session' } : null
      }
    }
  }

  return { result: { decision } }
}

export function approvalQuestion(title: string, params: JsonlRecord): PromptQuestion {
  const offered = Array.isArray(params.availableDecisions)
    ? params.availableDecisions.filter(
        (decision): decision is string =>
          typeof decision === 'string' && APPROVAL_DECISIONS.some((allowed) => allowed === decision)
      )
    : []
  const decisions = offered.length > 0 ? offered : APPROVAL_DECISIONS
  const options: PromptOption[] = decisions.map((decision) => ({
    id: decision,
    label: APPROVAL_LABELS[decision] ?? decision,
    ...(decision === 'cancel' || decision === 'decline' ? { tone: 'danger' as const } : {})
  }))
  return { id: 'decision', text: title, options }
}

export function codexQuestions(params: unknown): PromptQuestion[] {
  const questions = readRecord(params).questions
  if (!Array.isArray(questions)) return []

  return questions.flatMap((value) => {
    const question = readRecord(value)
    const id = readString(question.id)
    const text = readString(question.question) ?? readString(question.header)
    if (!id || !text) return []

    const options = Array.isArray(question.options)
      ? question.options.flatMap((optionValue) => {
          const option = readRecord(optionValue)
          const label = readString(option.label)
          if (!label || option.isOther === true) return []
          return [{ id: `${encodeURIComponent(id)}:${encodeURIComponent(label)}`, label }]
        })
      : []

    const allowText =
      options.length === 0 ||
      question.isOther === true ||
      (Array.isArray(question.options) &&
        question.options.some((option) => readRecord(option).isOther === true))

    return [{ id, text, options, ...(allowText ? { allowText: true } : {}) }]
  })
}

export function isMcpToolApproval(params: unknown): boolean {
  const record = readRecord(params)
  const meta = readRecord(record._meta)
  if (meta.codex_approval_kind !== 'mcp_tool_call') return false
  if (record.mode !== undefined && record.mode !== 'form') return false
  if (record.requestedSchema === undefined || record.requestedSchema === null) return true
  const schema = readRecord(record.requestedSchema)
  const properties = readRecord(schema.properties)
  return schema.type === 'object' && Object.keys(properties).length === 0
}

export function mcpApprovalDecisions(params: JsonlRecord): string[] {
  const persist = readRecord(params._meta).persist
  const persistsSession = Array.isArray(persist)
    ? persist.includes('session')
    : persist === 'session'
  return persistsSession
    ? [...MCP_APPROVAL_DECISIONS]
    : MCP_APPROVAL_DECISIONS.filter((decision) => decision !== 'acceptForSession')
}

export function approvalDetail(params: JsonlRecord): string | null {
  const command = params.command
  if (typeof command === 'string' && command.length > 0) return command
  if (Array.isArray(command) && command.every((part) => typeof part === 'string')) {
    return command.join(' ')
  }
  const meta = readRecord(params._meta)
  const toolParams = params.tool_params ?? meta.tool_params
  return (
    readString(params.reason) ??
    (params.changes === undefined ? null : JSON.stringify(params.changes, null, 2)) ??
    (toolParams === undefined ? null : JSON.stringify(toolParams, null, 2))
  )
}

export function codexMessageRole(type: string): MessageRole | null {
  if (type === 'userMessage') return 'user'
  if (type === 'agentMessage' || type === 'reasoning' || type === 'plan') return 'assistant'
  return null
}

export function extractItemText(item: JsonlRecord, type: string): string | null {
  if (type === 'reasoning') {
    return (
      readString(item.text) ??
      textsFromContent(item.summary, '\n\n') ??
      textsFromContent(item.content, '\n\n')
    )
  }
  return readString(item.text) ?? textsFromContent(item.content)
}

function textsFromContent(value: unknown, separator = '\n'): string | null {
  if (typeof value === 'string') return value.length > 0 ? value : null
  if (!Array.isArray(value)) return null
  const text = value
    .flatMap(
      (part) =>
        readString(readRecord(part).text) ??
        (typeof part === 'string' && part.length > 0 ? part : null)
    )
    .join(separator)
  return text.length > 0 ? text : null
}

export function codexTurnStatus(value: string | null): CodexTurnStatus {
  if (value === 'interrupted' || value === 'cancelled') return 'cancelled'
  if (value === 'failed' || value === 'systemError') return 'failed'
  return 'completed'
}

export function codexThreadIsActive(thread: JsonlRecord): boolean {
  return readString(readRecord(thread.status).type) === 'active'
}

export function readActiveTurnId(thread: JsonlRecord): string | null {
  const turns = Array.isArray(thread.turns) ? thread.turns : []
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = readRecord(turns[i])
    if (readString(turn.status) === 'inProgress') {
      return readString(turn.id)
    }
  }
  return null
}

export function historyFromThread(thread: JsonlRecord): HistoryEntry[] {
  const entries: HistoryEntry[] = []
  const turns = Array.isArray(thread.turns) ? thread.turns : []

  for (const turnValue of turns) {
    const turn = readRecord(turnValue)
    const startedSec = readNumber(turn.startedAt)
    const timestamp = startedSec !== undefined ? startedSec * 1000 : undefined
    const items = Array.isArray(turn.items) ? turn.items : []

    for (const itemValue of items) {
      const item = readRecord(itemValue)
      const itemId = readString(item.id)
      if (!itemId) continue

      const type = readString(item.type) ?? 'unknown'
      const role = codexMessageRole(type)
      if (role) {
        const text = extractItemText(item, type)
        if (!text) continue
        entries.push({
          type: 'message',
          id: itemId,
          role,
          content: [{ type: type === 'reasoning' ? 'reasoning' : 'text', text }],
          ...(timestamp === undefined ? {} : { timestamp })
        })
        continue
      }

      const classified = classifyCodexNonMessageItem(item)
      if (classified.kind !== 'tool') continue

      entries.push({
        type: 'tool',
        tool: normalizeCodexTool(item, codexItemToolStatus(item, true)),
        ...(timestamp === undefined ? {} : { timestamp })
      })
    }
  }

  return entries
}

export function extractTokenUsage(params: unknown): TokenUsage | null {
  const tokenUsage = readRecord(readRecord(params).tokenUsage)
  const last = readRecord(tokenUsage.last)
  const total = readRecord(tokenUsage.total)
  const inputTokens = readNumber(last.inputTokens) ?? readNumber(total.inputTokens)
  const outputTokens = readNumber(last.outputTokens) ?? readNumber(total.outputTokens)
  const contextTokens = readNumber(last.totalTokens)
  const totalTokens = readNumber(total.totalTokens) ?? contextTokens
  const contextWindow = readNumber(tokenUsage.modelContextWindow)

  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    totalTokens === undefined &&
    contextTokens === undefined &&
    contextWindow === undefined
  ) {
    return null
  }

  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(contextTokens === undefined ? {} : { contextTokens }),
    ...(contextWindow === undefined ? {} : { contextWindow })
  }
}

export function readThreadId(value: unknown): string | null {
  const record = readRecord(value)
  return readString(record.threadId) ?? readString(readRecord(record.thread).id)
}

export function readTurnId(value: unknown): string | null {
  const record = readRecord(value)
  return readString(record.turnId) ?? readString(readRecord(record.turn).id)
}

export function readTurnStatus(value: unknown): string | null {
  const record = readRecord(value)
  return readString(record.status) ?? readString(readRecord(record.turn).status)
}

export function readTurnErrorMessage(value: unknown): string | null {
  return readString(readRecord(readRecord(readRecord(value).turn).error).message)
}

export function readIdentifier(value: unknown): string | null {
  return typeof value === 'number' ? String(value) : readString(value)
}
