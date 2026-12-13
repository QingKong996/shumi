import type {
  PromptOption,
  PromptQuestion,
  PromptResponse,
  SessionActivity,
  ShumiEventPayload
} from '../../core'
import { readRecord, readString } from './protocol-helpers'
import {
  approvalDetail,
  approvalQuestion,
  codexQuestions,
  codexServerReply,
  isMcpToolApproval,
  MCP_APPROVAL_LABELS,
  mcpApprovalDecisions,
  PERMISSION_DECISIONS,
  PERMISSION_LABELS,
  readIdentifier,
  readThreadId,
  type PendingServerRequest
} from './session-parsers'

export type RequestBridgeHost = {
  getNativeSessionId: () => string
  emit: (payload: ShumiEventPayload) => void
  setActivity: (next: SessionActivity | null) => void
  clearWaitingActivityIfEmpty: (remainingCount: number) => void
  sendRaw: (record: {
    id: string | number
    result?: unknown
    error?: { code: number; message: string }
  }) => void
  reply: (id: string | number, result: unknown) => void
  replyWithError: (id: string | number, code: number, message: string) => void
}

export class CodexRequestBridge {
  private readonly pendingRequests = new Map<string, PendingServerRequest>()

  constructor(private readonly host: RequestBridgeHost) {}

  handleServerRequest(id: string | number, method: string, params: unknown): void {
    const incomingThreadId = readThreadId(params)
    const nativeSessionId = this.host.getNativeSessionId()
    if (incomingThreadId && nativeSessionId && incomingThreadId !== nativeSessionId) {
      this.host.replyWithError(id, -32001, 'Request belongs to another thread')
      return
    }

    switch (method) {
      case 'item/commandExecution/requestApproval':
        this.openApproval(id, method, params, 'Run command')
        return
      case 'item/fileChange/requestApproval':
        this.openApproval(id, method, params, 'Apply file changes')
        return
      case 'item/tool/requestUserInput':
        this.openQuestion(id, method, params)
        return
      case 'mcpServer/elicitation/request':
        this.handleMcpRequest(id, method, params)
        return
      case 'item/permissions/requestApproval':
        this.openPermissionsApproval(id, method, params)
        return
      case 'item/tool/call':
        this.host.reply(id, { contentItems: [], success: false })
        return
      case 'applyPatchApproval':
      case 'execCommandApproval':
        this.host.reply(id, { decision: 'abort' })
        return
      default:
        this.host.replyWithError(id, -32000, `Unsupported request: ${method}`)
    }
  }

  respond(requestId: string, response: PromptResponse): void {
    const pending = this.pendingRequests.get(requestId)
    if (!pending) {
      throw new Error(`Codex is not waiting on request ${requestId}`)
    }

    const reply = codexServerReply(pending, response)
    if ('error' in reply) {
      this.host.sendRaw({ id: pending.id, error: reply.error })
    } else {
      this.host.sendRaw({ id: pending.id, result: reply.result })
    }

    this.pendingRequests.delete(requestId)
    this.host.emit({
      type: 'request.closed',
      requestId,
      outcome: response.cancelled ? 'cancelled' : 'answered'
    })
    this.host.clearWaitingActivityIfEmpty(this.pendingRequests.size)
  }

  closeResolvedRequest(params: unknown): void {
    const requestId = readIdentifier(readRecord(params).requestId)
    if (!requestId) return

    if (this.pendingRequests.delete(requestId)) {
      this.host.emit({ type: 'request.closed', requestId, outcome: 'expired' })
      this.host.clearWaitingActivityIfEmpty(this.pendingRequests.size)
    }
  }

  expireAll(): void {
    for (const [requestId] of [...this.pendingRequests]) {
      this.pendingRequests.delete(requestId)
      this.host.emit({ type: 'request.closed', requestId, outcome: 'expired' })
    }
  }

  private openApproval(id: string | number, method: string, params: unknown, title: string): void {
    const requestId = String(id)
    if (this.pendingRequests.has(requestId)) {
      this.host.replyWithError(id, -32001, 'Duplicate request id')
      return
    }

    const record = readRecord(params)
    const question = approvalQuestion(title, record)
    this.pendingRequests.set(requestId, {
      id,
      method,
      kind: 'approval',
      questions: [question],
      optionAnswers: new Map(question.options.map((opt) => [opt.id, opt.label]))
    })
    this.host.emit({
      type: 'request.opened',
      requestId,
      kind: 'approval',
      title,
      detail: approvalDetail(record),
      questions: [question]
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for approval' })
  }

  private openPermissionsApproval(id: string | number, method: string, params: unknown): void {
    const requestId = String(id)
    if (this.pendingRequests.has(requestId)) {
      this.host.replyWithError(id, -32001, 'Duplicate request id')
      return
    }

    const record = readRecord(params)
    const title = readString(record.reason) ?? 'Grant additional permissions'
    const options: PromptOption[] = PERMISSION_DECISIONS.map((decision) => ({
      id: decision,
      label: PERMISSION_LABELS[decision],
      ...(decision === 'deny' ? { tone: 'danger' as const } : {})
    }))
    const question: PromptQuestion = { id: 'decision', text: title, options }

    this.pendingRequests.set(requestId, {
      id,
      method,
      kind: 'permissions-approval',
      questions: [question],
      optionAnswers: new Map(options.map((opt) => [opt.id, opt.label])),
      requestedPermissions: record.permissions ?? {}
    })
    this.host.emit({
      type: 'request.opened',
      requestId,
      kind: 'approval',
      title,
      detail: record.permissions ? JSON.stringify(record.permissions, null, 2) : null,
      questions: [question]
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for approval' })
  }

  private openQuestion(id: string | number, method: string, params: unknown): void {
    const requestId = String(id)
    const questions = codexQuestions(params)
    if (questions.length === 0) {
      this.host.replyWithError(id, -32001, 'No usable question provided')
      return
    }
    if (this.pendingRequests.has(requestId)) {
      this.host.replyWithError(id, -32001, 'Duplicate request id')
      return
    }

    const optionAnswers = new Map<string, string>()
    for (const q of questions) {
      for (const opt of q.options) {
        optionAnswers.set(opt.id, opt.label)
      }
    }

    this.pendingRequests.set(requestId, {
      id,
      method,
      kind: 'question',
      questions,
      optionAnswers
    })
    this.host.emit({
      type: 'request.opened',
      requestId,
      kind: 'question',
      title: readString(readRecord(params).title) ?? 'Input required',
      detail: null,
      questions
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for input' })
  }

  private handleMcpRequest(id: string | number, method: string, params: unknown): void {
    if (!isMcpToolApproval(params)) {
      this.host.reply(id, { action: 'decline', content: null, _meta: null })
      return
    }

    const requestId = String(id)
    if (this.pendingRequests.has(requestId)) {
      this.host.replyWithError(id, -32001, 'Duplicate request id')
      return
    }

    const record = readRecord(params)
    const decisions = mcpApprovalDecisions(record)
    const title = readString(record.message) ?? 'Allow MCP tool call'
    const options: PromptOption[] = decisions.map((decision) => ({
      id: decision,
      label: MCP_APPROVAL_LABELS[decision] ?? decision,
      ...(decision === 'cancel' ? { tone: 'danger' as const } : {})
    }))
    const question: PromptQuestion = { id: 'decision', text: title, options }

    this.pendingRequests.set(requestId, {
      id,
      method,
      kind: 'mcp-approval',
      questions: [question],
      optionAnswers: new Map(options.map((opt) => [opt.id, opt.label]))
    })
    this.host.emit({
      type: 'request.opened',
      requestId,
      kind: 'approval',
      title,
      detail: approvalDetail(record),
      questions: [question]
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for approval' })
  }
}
