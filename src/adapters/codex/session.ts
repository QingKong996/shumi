import { randomUUID } from 'node:crypto'

import type {
  HarnessSession,
  HistoryEntry,
  OpenHarnessSessionInput,
  PromptResponse,
  SessionEventSink,
  SessionSettings,
  SessionSettingsPatch,
  SessionStatus,
  ShumiEventPayload
} from '../../core'
import {
  JsonlRpcRequestError,
  JsonlRpcRequester,
  type JsonlRecord,
  type JsonlRpcTransport
} from './jsonl-rpc'
import {
  buildCodexSessionSettings,
  CODEX_APPROVAL_KEY,
  CODEX_CODEC,
  CODEX_SANDBOX_KEY,
  initializeCodexAppServer,
  isRecord,
  isWritableApprovalPolicy,
  isWritableSandboxMode,
  parseApprovalPolicy,
  parseSandboxValue,
  readRecord,
  readString,
  sandboxModeToTurnPolicy
} from './protocol-helpers'
import {
  codexThreadIsActive,
  codexTurnStatus,
  extractTokenUsage,
  historyFromThread,
  readActiveTurnId,
  readThreadId,
  readTurnErrorMessage,
  readTurnId,
  readTurnStatus
} from './session-parsers'
import { CodexRequestBridge } from './session-requests'
import { CodexStreamTracker } from './session-stream'

export class CodexHarnessSession implements HarnessSession {
  private readonly requester: JsonlRpcRequester
  private readonly stream: CodexStreamTracker
  private readonly requests: CodexRequestBridge
  private sendQueue = Promise.resolve()

  private _nativeSessionId = ''
  private _cwd = ''
  private _initialHistory: HistoryEntry[] = []
  private _initialStatus: SessionStatus = 'idle'

  private model: string | null = null
  private effort: string | null = null
  private approvalPolicy: string | null = null
  private sandbox: string | null = null
  private approvalDirty = false
  private sandboxDirty = false

  private activeTurnId: string | null = null
  private ready = false
  private ended = false
  private stopping = false

  constructor(
    private readonly transport: JsonlRpcTransport,
    private readonly sink: SessionEventSink,
    requestTimeoutMs = 30_000
  ) {
    this.requester = new JsonlRpcRequester(transport, CODEX_CODEC, requestTimeoutMs)
    this.stream = new CodexStreamTracker((payload) => this.emit(payload))
    this.requests = new CodexRequestBridge({
      getNativeSessionId: () => this._nativeSessionId,
      emit: (payload) => this.emit(payload),
      setActivity: (next) => this.stream.setActivity(next),
      clearWaitingActivityIfEmpty: (remaining) => {
        if (remaining === 0) {
          this.stream.clearActivityIfKind('waiting')
        }
      },
      sendRaw: (record) => this.transport.send(record),
      reply: (id, result) => this.reply(id, result),
      replyWithError: (id, code, message) => this.replyWithError(id, code, message)
    })
    transport.onRecord((record) => this.handleRecord(record))
    transport.onClose((error) => this.handleClose(error))
  }

  get nativeSessionId(): string {
    return this._nativeSessionId
  }

  get cwd(): string {
    return this._cwd
  }

  get initialHistory(): HistoryEntry[] {
    return this._initialHistory
  }

  get initialStatus(): SessionStatus {
    return this._initialStatus
  }

  getSettings(): SessionSettings {
    return buildCodexSessionSettings({
      model: this.model,
      effort: this.effort,
      approvalPolicy: this.approvalPolicy,
      sandbox: this.sandbox
    })
  }

  async open(input: OpenHarnessSessionInput): Promise<void> {
    try {
      await initializeCodexAppServer(this.requester, this.transport)

      const requestedModel = input.settings?.model ?? null
      const requestedEffort = input.settings?.effort ?? null
      const requestedApproval = input.settings?.values?.[CODEX_APPROVAL_KEY] ?? null
      const requestedSandbox = input.settings?.values?.[CODEX_SANDBOX_KEY] ?? null

      const method = input.resumeId ? 'thread/resume' : 'thread/start'
      const params: JsonlRecord = input.resumeId
        ? {
            threadId: input.resumeId,
            ...(input.cwd ? { cwd: input.cwd } : {}),
            ...(requestedModel ? { model: requestedModel } : {}),
            ...(isWritableApprovalPolicy(requestedApproval)
              ? { approvalPolicy: requestedApproval }
              : {}),
            ...(isWritableSandboxMode(requestedSandbox) ? { sandbox: requestedSandbox } : {})
          }
        : {
            ...(input.cwd ? { cwd: input.cwd } : {}),
            threadSource: 'user',
            ...(requestedModel ? { model: requestedModel } : {}),
            ...(isWritableApprovalPolicy(requestedApproval)
              ? { approvalPolicy: requestedApproval }
              : {}),
            ...(isWritableSandboxMode(requestedSandbox) ? { sandbox: requestedSandbox } : {})
          }

      const opened = await this.requester.request(method, params, { timeoutMs: 30_000 })
      const result = readRecord(opened)
      const thread = readRecord(result.thread)
      const threadId = readThreadId(opened)

      if (!threadId) {
        throw new Error('Codex app-server did not return a thread id')
      }

      this._nativeSessionId = threadId
      this._cwd = readString(result.cwd) ?? readString(thread.cwd) ?? input.cwd ?? process.cwd()

      this.model = readString(result.model) ?? readString(thread.model) ?? requestedModel
      this.effort =
        readString(result.reasoningEffort) ??
        readString(result.effort) ??
        readString(thread.reasoningEffort) ??
        requestedEffort
      this.approvalPolicy = parseApprovalPolicy(result.approvalPolicy) ?? requestedApproval
      this.sandbox = parseSandboxValue(result.sandbox) ?? requestedSandbox

      this.ready = true

      if (input.resumeId) {
        this.activeTurnId = readActiveTurnId(thread)
        this._initialHistory = historyFromThread(thread)
        this._initialStatus = codexThreadIsActive(thread) ? 'running' : 'idle'
      } else {
        this._initialHistory = []
        this._initialStatus = 'idle'
      }

      this.emit({
        type: 'session.started',
        harness: 'codex',
        cwd: this._cwd,
        settings: this.getSettings()
      })
      this.emit({ type: 'session.status', status: this._initialStatus })
    } catch (error) {
      this.stopping = true
      await this.transport.close().catch(() => undefined)
      throw error
    }
  }

  send(text: string): Promise<void> {
    const operation = this.sendQueue.then(() => this.performSend(text))
    this.sendQueue = operation.catch(() => undefined)
    return operation
  }

  async interrupt(): Promise<void> {
    if (!this._nativeSessionId) return

    if (!this.activeTurnId) {
      await this.sendQueue
    }

    const turnId = this.activeTurnId
    if (!turnId) return

    try {
      await this.requester.request(
        'turn/interrupt',
        { threadId: this._nativeSessionId, turnId },
        { timeoutMs: 5_000 }
      )
    } catch (error) {
      if (error instanceof JsonlRpcRequestError && error.code === -32600) {
        return
      }
      throw error
    }
  }

  async respond(requestId: string, response: PromptResponse): Promise<void> {
    this.requests.respond(requestId, response)
  }

  async updateSettings(patch: SessionSettingsPatch): Promise<SessionSettings> {
    if (patch.model !== undefined) {
      this.model = patch.model
    }
    if (patch.effort !== undefined) {
      this.effort = patch.effort
    }
    if (patch.values && CODEX_APPROVAL_KEY in patch.values) {
      const nextApproval = patch.values[CODEX_APPROVAL_KEY] ?? null
      if (nextApproval !== null && !isWritableApprovalPolicy(nextApproval)) {
        throw new Error(`Unsupported Codex approvalPolicy: ${nextApproval}`)
      }
      this.approvalPolicy = nextApproval
      this.approvalDirty = true
    }
    if (patch.values && CODEX_SANDBOX_KEY in patch.values) {
      const nextSandbox = patch.values[CODEX_SANDBOX_KEY] ?? null
      if (nextSandbox !== null && !isWritableSandboxMode(nextSandbox)) {
        throw new Error(`Unsupported Codex sandbox mode: ${nextSandbox}`)
      }
      this.sandbox = nextSandbox
      this.sandboxDirty = true
    }

    const next = this.getSettings()
    this.emit({ type: 'session.settings', settings: next })
    return next
  }

  async stop(): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    this.ended = true
    this.stream.closeRemaining('cancelled')
    this.requests.expireAll()
    this.stream.setActivity(null)
    this.emit({ type: 'session.ended', reason: 'stopped' })
    await this.transport.close()
  }

  private async performSend(text: string): Promise<void> {
    if (!this._nativeSessionId) {
      throw new Error('Codex thread is not open')
    }

    const trimmed = text.trim()
    if (!trimmed) {
      throw new Error('Prompt text is empty')
    }

    const turnInput = [{ type: 'text', text: trimmed, text_elements: [] }]
    const clientUserMessageId = randomUUID()

    if (this.activeTurnId) {
      try {
        await this.requester.request(
          'turn/steer',
          {
            threadId: this._nativeSessionId,
            expectedTurnId: this.activeTurnId,
            clientUserMessageId,
            input: turnInput
          },
          { timeoutMs: 30_000 }
        )
        return
      } catch (error) {
        if (!(error instanceof JsonlRpcRequestError) || error.code !== -32600) {
          throw error
        }
        this.activeTurnId = null
      }
    }

    const sandboxPolicy =
      this.sandboxDirty && this.sandbox ? sandboxModeToTurnPolicy(this.sandbox) : null

    const turnParams: JsonlRecord = {
      threadId: this._nativeSessionId,
      clientUserMessageId,
      input: turnInput,
      ...(this.model ? { model: this.model } : {}),
      ...(this.effort ? { effort: this.effort } : {}),
      ...(this.approvalDirty && isWritableApprovalPolicy(this.approvalPolicy)
        ? { approvalPolicy: this.approvalPolicy }
        : {}),
      ...(sandboxPolicy ? { sandboxPolicy } : {})
    }

    const result = await this.requester.request('turn/start', turnParams, { timeoutMs: 30_000 })
    this.approvalDirty = false
    this.sandboxDirty = false

    const turnId = readTurnId(result)
    if (turnId) {
      this.adoptTurn(turnId)
    }
  }

  private emit(payload: ShumiEventPayload): void {
    this.sink.emit(payload)
  }

  private handleRecord(record: JsonlRecord): void {
    const method = readString(record.method)
    if (!method || 'result' in record || isRecord(record.error)) {
      return
    }

    if (typeof record.id === 'string' || typeof record.id === 'number') {
      this.requests.handleServerRequest(record.id, method, record.params)
      return
    }

    this.handleNotification(method, record.params)
  }

  private handleNotification(method: string, params: unknown): void {
    const incomingThreadId = readThreadId(params)
    if (incomingThreadId && this._nativeSessionId && incomingThreadId !== this._nativeSessionId) {
      return
    }

    if (!this.ready) {
      if (method === 'error' || method === 'warning' || method === 'configWarning') {
        this.handleDiagnostic(method, params)
      }
      return
    }

    switch (method) {
      case 'thread/status/changed':
        this.updateStatus(params)
        return
      case 'turn/started': {
        const turnId = readTurnId(params)
        if (turnId) this.adoptTurn(turnId)
        return
      }
      case 'turn/completed':
        this.completeTurn(params)
        return
      case 'turn/plan/updated':
        this.stream.updateTurnPlan(params, this.activeTurnId)
        return
      case 'item/started':
        this.stream.openItem(params)
        return
      case 'item/completed':
        this.stream.closeItem(params)
        return
      case 'item/agentMessage/delta':
      case 'item/plan/delta':
        this.stream.appendItemDelta(params, 'text')
        return
      case 'item/reasoning/textDelta':
      case 'item/reasoning/summaryTextDelta':
        this.stream.appendItemDelta(params, 'reasoning')
        return
      case 'item/reasoning/summaryPartAdded':
        this.stream.appendReasoningPartBreak(params)
        return
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta':
      case 'item/mcpToolCall/progress':
        this.stream.appendToolDelta(params)
        return
      case 'item/fileChange/patchUpdated':
        this.stream.updateToolPatch(params)
        return
      case 'thread/tokenUsage/updated': {
        const usage = extractTokenUsage(params)
        if (usage) this.emit({ type: 'usage.updated', usage })
        return
      }
      case 'serverRequest/resolved':
        this.requests.closeResolvedRequest(params)
        return
      case 'thread/closed':
        this.handleThreadClosed(params)
        return
      case 'thread/compacted':
        this.stream.clearActivityIfKind('compacting')
        this.emit({ type: 'diagnostic', level: 'info', message: 'Context compacted' })
        return
      case 'error':
      case 'warning':
      case 'guardianWarning':
      case 'configWarning':
      case 'deprecationNotice':
        this.handleDiagnostic(method, params)
        return
      default:
        return
    }
  }

  private updateStatus(params: unknown): void {
    const status = readRecord(readRecord(params).status)
    const type = readString(status.type)
    if (type === 'active') {
      this.emit({ type: 'session.status', status: 'running' })
      const flags = Array.isArray(status.activeFlags) ? status.activeFlags : []
      if (flags.includes('waitingOnApproval')) {
        this.stream.setActivity({ kind: 'waiting', label: 'Waiting for approval' })
      } else if (flags.includes('waitingOnUserInput')) {
        this.stream.setActivity({ kind: 'waiting', label: 'Waiting for input' })
      }
    } else if (type === 'idle') {
      this.stream.setActivity(null)
      this.emit({ type: 'session.status', status: 'idle' })
    } else if (type === 'systemError') {
      this.stream.setActivity(null)
      this.emit({
        type: 'diagnostic',
        level: 'error',
        message: readString(status.message) ?? 'Codex thread entered systemError'
      })
    }
  }

  private adoptTurn(turnId: string): void {
    if (this.activeTurnId === turnId) return
    this.activeTurnId = turnId
    this.emit({ type: 'turn.started', turnId })
    this.emit({ type: 'session.status', status: 'running' })
  }

  private completeTurn(params: unknown): void {
    const turnId = readTurnId(params) ?? this.activeTurnId
    if (!turnId) return

    const status = codexTurnStatus(readTurnStatus(params))
    const message = readTurnErrorMessage(params)

    this.stream.closeRemaining(status)
    this.stream.setActivity(null)

    if (this.activeTurnId === turnId) {
      this.activeTurnId = null
    }

    this.emit({
      type: 'turn.completed',
      turnId,
      status,
      ...(message ? { message } : {})
    })
    this.emit({ type: 'session.status', status: 'idle' })
  }

  private handleDiagnostic(method: string, params: unknown): void {
    const record = readRecord(params)
    const error = readRecord(record.error)
    const message =
      readString(error.message) ?? readString(record.message) ?? `Codex sent ${method}`
    const level =
      method === 'error'
        ? 'error'
        : method === 'warning' || method === 'configWarning'
          ? 'warning'
          : 'info'

    this.emit({ type: 'diagnostic', level, message })
  }

  private handleThreadClosed(params: unknown): void {
    if (this.ended) return
    this.ended = true
    this.stopping = true
    this.stream.closeRemaining('cancelled')
    this.requests.expireAll()
    this.stream.setActivity(null)
    this.emit({
      type: 'session.ended',
      reason: 'exited',
      message: readString(readRecord(params).reason) ?? 'Codex closed the thread'
    })
    void this.transport.close()
  }

  private reply(id: string | number, result: unknown): void {
    try {
      this.transport.send({ id, result })
    } catch (error) {
      void this.transport.close(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private replyWithError(id: string | number, code: number, message: string): void {
    try {
      this.transport.send({ id, error: { code, message } })
    } catch (error) {
      void this.transport.close(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private handleClose(error: Error): void {
    if (this.stopping || this.ended) return
    this.ended = true
    this.stream.closeRemaining('failed')
    this.requests.expireAll()
    this.stream.setActivity(null)

    if (this.activeTurnId) {
      this.emit({
        type: 'turn.completed',
        turnId: this.activeTurnId,
        status: 'failed',
        message: error.message
      })
      this.activeTurnId = null
    }

    this.emit({ type: 'session.ended', reason: 'exited', message: error.message })
  }
}
