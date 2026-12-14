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
  buildPiSessionSettings,
  extractPiModelRef,
  extractPiStatsUsage,
  extractPiUsage,
  isPiSteeringMode,
  isPiThinkingLevel,
  parsePiModelId,
  PI_STEERING_MODE_KEY,
  readNumber,
  readRecord,
  readString
} from './protocol-helpers'
import { PiRpcRequester, type PiJsonRecord, type PiRpcTransport } from './rpc-transport'
import { PiExtensionUiBridge } from './session-requests'
import { PiStreamTracker } from './session-stream'
import { historyFromPiMessages } from './tool-normalizer'

export class PiHarnessSession implements HarnessSession {
  private readonly requester: PiRpcRequester
  private readonly stream: PiStreamTracker
  private readonly requests: PiExtensionUiBridge
  private sendQueue = Promise.resolve()

  private _nativeSessionId = ''
  private _cwd = ''
  private _initialHistory: HistoryEntry[] = []
  private _initialStatus: SessionStatus = 'idle'

  private model: string | null = null
  private effort: string | null = null
  private steeringMode: string | null = null
  private contextWindow: number | undefined

  private activeTurnId: string | null = null
  private lastErrorMessage: string | null = null
  private ready = false
  private ended = false
  private stopping = false

  constructor(
    private readonly transport: PiRpcTransport,
    private readonly sink: SessionEventSink,
    requestTimeoutMs = 30_000
  ) {
    this.requester = new PiRpcRequester(transport, requestTimeoutMs)
    this.stream = new PiStreamTracker((payload) => this.emit(payload))
    this.requests = new PiExtensionUiBridge({
      emit: (payload) => this.emit(payload),
      setActivity: (next) => this.stream.setActivity(next),
      clearWaitingActivityIfEmpty: (remaining) => {
        if (remaining === 0) {
          this.stream.clearActivityIfKind('waiting')
        }
      },
      send: (record) => this.transport.send(record)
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
    return buildPiSessionSettings({
      model: this.model,
      effort: this.effort,
      steeringMode: this.steeringMode
    })
  }

  async open(input: OpenHarnessSessionInput): Promise<void> {
    try {
      const initialState = readRecord(
        await this.requester.request('get_state', undefined, { timeoutMs: 20_000 })
      )
      this.applyStateRecord(initialState)

      const requested = input.settings
      let settingsMutated = false
      if (requested?.model) {
        await this.applyModelCommand(requested.model)
        settingsMutated = true
      }
      if (requested?.effort) {
        await this.applyThinkingCommand(requested.effort)
        settingsMutated = true
      }
      const requestedSteering = requested?.values?.[PI_STEERING_MODE_KEY]
      if (requestedSteering !== undefined && requestedSteering !== null) {
        await this.applySteeringModeCommand(requestedSteering)
        settingsMutated = true
      }

      const authoritativeState = settingsMutated
        ? readRecord(await this.requester.request('get_state', undefined, { timeoutMs: 15_000 }))
        : initialState
      this.applyStateRecord(authoritativeState)

      const sessionId = readString(authoritativeState.sessionId) ?? input.resumeId ?? randomUUID()
      this._nativeSessionId = sessionId
      this._cwd = input.cwd || process.cwd()

      let initialUsage = null
      if (input.resumeId) {
        const [messagesResult, statsResult] = await Promise.all([
          this.requester.request('get_messages', undefined, { timeoutMs: 20_000 }),
          this.requester
            .request('get_session_stats', undefined, { timeoutMs: 10_000 })
            .catch(() => null)
        ])
        this._initialHistory = historyFromPiMessages(readRecord(messagesResult).messages)
        initialUsage = extractPiStatsUsage(statsResult)
      } else {
        this._initialHistory = []
      }

      this._initialStatus = authoritativeState.isStreaming === true ? 'running' : 'idle'
      this.ready = true

      this.emit({
        type: 'session.started',
        harness: 'pi',
        cwd: this._cwd,
        settings: this.getSettings()
      })
      this.emit({ type: 'session.status', status: this._initialStatus })
      if (initialUsage) {
        this.emit({ type: 'usage.updated', usage: initialUsage })
      }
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
    if (!this.activeTurnId) {
      await this.sendQueue
    }
    if (!this.activeTurnId) return

    await this.requester.request('clear_queue', undefined, { timeoutMs: 5_000 }).catch(() => null)
    await this.requester.request('abort', undefined, { timeoutMs: 10_000 })
  }

  async respond(requestId: string, response: PromptResponse): Promise<void> {
    this.requests.respond(requestId, response)
  }

  async updateSettings(patch: SessionSettingsPatch): Promise<SessionSettings> {
    let changed = false

    if (patch.model !== undefined && patch.model !== null) {
      await this.applyModelCommand(patch.model)
      changed = true
    }

    if (patch.effort !== undefined && patch.effort !== null) {
      await this.applyThinkingCommand(patch.effort)
      changed = true
    }

    if (patch.values && PI_STEERING_MODE_KEY in patch.values) {
      const nextSteering = patch.values[PI_STEERING_MODE_KEY]
      if (nextSteering !== null && nextSteering !== undefined) {
        await this.applySteeringModeCommand(nextSteering)
        changed = true
      }
    }

    if (changed) {
      const refreshed = readRecord(
        await this.requester.request('get_state', undefined, { timeoutMs: 10_000 })
      )
      this.applyStateRecord(refreshed)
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
      throw new Error('Pi session is not open')
    }

    const trimmed = text.trim()
    if (!trimmed) {
      throw new Error('Prompt text is empty')
    }

    const params: PiJsonRecord = {
      message: trimmed,
      ...(this.activeTurnId ? { streamingBehavior: 'steer' } : {})
    }
    const result = readRecord(await this.requester.request('prompt', params, { timeoutMs: 30_000 }))
    const disposition = readString(result.disposition)
    if (disposition === 'started') {
      this.adoptTurn()
    }
  }

  private async applyModelCommand(compositeModel: string): Promise<void> {
    const parsed = parsePiModelId(compositeModel)
    if (!parsed) {
      throw new Error(`Invalid Pi model id (expected "provider/modelId"): ${compositeModel}`)
    }
    const result = await this.requester.request(
      'set_model',
      { provider: parsed.provider, modelId: parsed.modelId },
      { timeoutMs: 15_000 }
    )
    const ref = extractPiModelRef(result)
    if (ref) {
      this.model = ref.id
      this.contextWindow = ref.contextWindow
    } else {
      this.model = compositeModel
    }
  }

  private async applyThinkingCommand(level: string): Promise<void> {
    if (!isPiThinkingLevel(level)) {
      throw new Error(`Unsupported Pi thinking level: ${level}`)
    }
    await this.requester.request('set_thinking_level', { level }, { timeoutMs: 10_000 })
    this.effort = level
  }

  private async applySteeringModeCommand(mode: string): Promise<void> {
    if (!isPiSteeringMode(mode)) {
      throw new Error(`Unsupported Pi steeringMode: ${mode}`)
    }
    await this.requester.request('set_steering_mode', { mode }, { timeoutMs: 10_000 })
    this.steeringMode = mode
  }

  private applyStateRecord(state: PiJsonRecord): void {
    const modelRef = extractPiModelRef(state.model)
    if (modelRef) {
      this.model = modelRef.id
      this.contextWindow = modelRef.contextWindow
    }
    const thinkingLevel = readString(state.thinkingLevel)
    if (thinkingLevel) {
      this.effort = thinkingLevel
    }
    const steering = readString(state.steeringMode)
    if (isPiSteeringMode(steering)) {
      this.steeringMode = steering
    }
  }

  private emit(payload: ShumiEventPayload): void {
    this.sink.emit(payload)
  }

  private handleRecord(record: PiJsonRecord): void {
    const type = readString(record.type)
    if (!type || type === 'response') return

    if (type === 'extension_ui_request') {
      if (this.ready) {
        this.requests.handleRequest(record)
      }
      return
    }

    if (!this.ready) {
      if (type === 'extension_error') {
        const message = readString(record.error) ?? 'Pi extension error'
        this.emit({ type: 'diagnostic', level: 'error', message })
      }
      return
    }

    switch (type) {
      case 'agent_start':
        this.adoptTurn()
        return
      case 'agent_settled':
        this.settleTurn(record.aborted === true)
        return
      case 'message_start':
        this.stream.handleMessageStart(readRecord(record.message))
        return
      case 'message_update': {
        this.stream.handleMessageUpdate(record)
        const usage = extractPiUsage(record.usage, this.contextWindow)
        if (usage) {
          this.emit({ type: 'usage.updated', usage })
        }
        return
      }
      case 'message_end': {
        const message = readRecord(record.message)
        this.stream.handleMessageEnd(message)
        if (readString(message.role) === 'assistant') {
          const usage = extractPiUsage(message.usage, this.contextWindow)
          if (usage) {
            this.emit({ type: 'usage.updated', usage })
          }
          if (readString(message.stopReason) === 'error') {
            const errMsg = readString(message.errorMessage) ?? 'Pi assistant turn failed'
            this.lastErrorMessage = errMsg
          }
        }
        return
      }
      case 'tool_execution_start':
        this.stream.handleToolStart(record)
        return
      case 'tool_execution_update':
        this.stream.handleToolUpdate(record)
        return
      case 'tool_execution_end':
        this.stream.handleToolEnd(record)
        return
      case 'compaction_start':
        this.stream.setActivity({ kind: 'compacting', label: 'Compacting context' })
        return
      case 'compaction_end': {
        this.stream.clearActivityIfKind('compacting')
        const errorMessage = readString(record.errorMessage)
        if (errorMessage) {
          this.emit({ type: 'diagnostic', level: 'error', message: errorMessage })
        } else if (record.aborted !== true) {
          this.emit({ type: 'diagnostic', level: 'info', message: 'Context compacted' })
        }
        return
      }
      case 'auto_retry_start': {
        const attempt = readNumber(record.attempt)
        const maxAttempts = readNumber(record.maxAttempts)
        const detail = readString(record.errorMessage) ?? 'Retrying request'
        const prefix =
          attempt !== undefined && maxAttempts !== undefined
            ? `Retry ${attempt}/${maxAttempts}: `
            : 'Retrying: '
        this.emit({ type: 'diagnostic', level: 'warning', message: `${prefix}${detail}` })
        return
      }
      case 'auto_retry_end': {
        if (record.success === false) {
          const finalError = readString(record.finalError) ?? 'Pi retry failed'
          this.lastErrorMessage = finalError
          this.emit({ type: 'diagnostic', level: 'error', message: finalError })
        }
        return
      }
      case 'thinking_level_changed': {
        const level = readString(record.level)
        if (level && level !== this.effort) {
          this.effort = level
          this.emit({ type: 'session.settings', settings: this.getSettings() })
        }
        return
      }
      case 'extension_error': {
        const message = readString(record.error) ?? 'Pi extension error'
        this.emit({ type: 'diagnostic', level: 'error', message })
        return
      }
      default:
        return
    }
  }

  private adoptTurn(): void {
    if (this.activeTurnId) return
    const turnId = randomUUID()
    this.activeTurnId = turnId
    this.lastErrorMessage = null
    this.emit({ type: 'turn.started', turnId })
    this.emit({ type: 'session.status', status: 'running' })
  }

  private settleTurn(aborted: boolean): void {
    const turnId = this.activeTurnId ?? randomUUID()
    const status = aborted ? 'cancelled' : this.lastErrorMessage ? 'failed' : 'completed'
    const message = status === 'failed' ? this.lastErrorMessage : null

    this.stream.closeRemaining(status)
    this.stream.setActivity(null)
    this.activeTurnId = null
    this.lastErrorMessage = null

    this.emit({
      type: 'turn.completed',
      turnId,
      status,
      ...(message ? { message } : {})
    })
    this.emit({ type: 'session.status', status: 'idle' })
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
