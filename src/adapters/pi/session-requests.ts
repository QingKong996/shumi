import type {
  PromptOption,
  PromptQuestion,
  PromptResponse,
  SessionActivity,
  ShumiEventPayload
} from '../../core'
import { readString } from './protocol-helpers'
import type { PiJsonRecord } from './rpc-transport'

type PendingUiRequest = {
  id: string
  method: 'select' | 'confirm' | 'input' | 'editor'
  options: Map<string, string>
}

export type PiExtensionUiBridgeHost = {
  emit: (payload: ShumiEventPayload) => void
  setActivity: (next: SessionActivity | null) => void
  clearWaitingActivityIfEmpty: (remainingCount: number) => void
  send: (record: PiJsonRecord) => void
}

export class PiExtensionUiBridge {
  private readonly pending = new Map<string, PendingUiRequest>()

  constructor(private readonly host: PiExtensionUiBridgeHost) {}

  handleRequest(record: PiJsonRecord): void {
    const id = readString(record.id)
    const method = readString(record.method)
    if (!id || !method) return

    if (method === 'notify') {
      const message = readString(record.message)
      if (!message) return
      const rawLevel = readString(record.notifyType)
      const level = rawLevel === 'error' || rawLevel === 'warning' ? rawLevel : 'info'
      this.host.emit({ type: 'diagnostic', level, message })
      return
    }

    if (method === 'confirm') {
      this.openConfirm(id, record)
      return
    }

    if (method === 'select') {
      this.openSelect(id, record)
      return
    }

    if (method === 'input' || method === 'editor') {
      this.openTextPrompt(id, method, record)
    }
  }

  respond(requestId: string, response: PromptResponse): void {
    const pending = this.pending.get(requestId)
    if (!pending) {
      throw new Error(`Pi is not waiting on request ${requestId}`)
    }

    const wireResponse = this.buildWireResponse(pending, response)
    this.host.send(wireResponse)
    this.pending.delete(requestId)
    this.host.emit({
      type: 'request.closed',
      requestId,
      outcome: response.cancelled ? 'cancelled' : 'answered'
    })
    this.host.clearWaitingActivityIfEmpty(this.pending.size)
  }

  expireAll(): void {
    for (const [requestId] of [...this.pending]) {
      this.pending.delete(requestId)
      this.host.emit({ type: 'request.closed', requestId, outcome: 'expired' })
    }
  }

  private openConfirm(id: string, record: PiJsonRecord): void {
    if (this.pending.has(id)) return
    const title = readString(record.title) ?? 'Confirm action'
    const message = readString(record.message)
    const options: PromptOption[] = [
      { id: 'confirm', label: 'Confirm' },
      { id: 'cancel', label: 'Cancel', tone: 'danger' }
    ]
    const question: PromptQuestion = { id: 'confirm', text: title, options }
    this.pending.set(id, {
      id,
      method: 'confirm',
      options: new Map([
        ['confirm', 'confirm'],
        ['cancel', 'cancel']
      ])
    })
    this.host.emit({
      type: 'request.opened',
      requestId: id,
      kind: 'approval',
      title,
      detail: message,
      questions: [question]
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for approval' })
  }

  private openSelect(id: string, record: PiJsonRecord): void {
    if (this.pending.has(id)) return
    const title = readString(record.title) ?? 'Select an option'
    const rawOptions = Array.isArray(record.options)
      ? record.options.filter((item): item is string => typeof item === 'string')
      : []
    const optionMap = new Map<string, string>()
    const options: PromptOption[] = rawOptions.map((label, idx) => {
      const optionId = `opt-${idx}`
      optionMap.set(optionId, label)
      return { id: optionId, label }
    })
    const question: PromptQuestion = {
      id: 'selection',
      text: title,
      options,
      allowText: options.length === 0
    }
    this.pending.set(id, { id, method: 'select', options: optionMap })
    this.host.emit({
      type: 'request.opened',
      requestId: id,
      kind: 'question',
      title,
      detail: null,
      questions: [question]
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for input' })
  }

  private openTextPrompt(id: string, method: 'input' | 'editor', record: PiJsonRecord): void {
    if (this.pending.has(id)) return
    const title = readString(record.title) ?? 'Input required'
    const placeholder = readString(record.placeholder) ?? undefined
    const prefill = method === 'editor' ? (readString(record.prefill) ?? undefined) : undefined
    const question: PromptQuestion = {
      id: 'value',
      text: title,
      options: [],
      allowText: true,
      multiline: method === 'editor',
      ...(placeholder ? { placeholder } : {}),
      ...(prefill !== undefined ? { initialValue: prefill } : {})
    }
    this.pending.set(id, { id, method, options: new Map() })
    this.host.emit({
      type: 'request.opened',
      requestId: id,
      kind: 'question',
      title,
      detail: null,
      questions: [question]
    })
    this.host.setActivity({ kind: 'waiting', label: 'Waiting for input' })
  }

  private buildWireResponse(pending: PendingUiRequest, response: PromptResponse): PiJsonRecord {
    if (response.cancelled) {
      return { type: 'extension_ui_response', id: pending.id, cancelled: true }
    }

    const answer = response.answers[0]
    if (pending.method === 'confirm') {
      const confirmed = answer?.optionId === 'confirm'
      return { type: 'extension_ui_response', id: pending.id, confirmed }
    }

    if (pending.method === 'select') {
      const selected =
        (answer?.optionId ? pending.options.get(answer.optionId) : undefined) ??
        answer?.text ??
        null
      if (selected === null) {
        return { type: 'extension_ui_response', id: pending.id, cancelled: true }
      }
      return { type: 'extension_ui_response', id: pending.id, value: selected }
    }

    const value = answer?.text ?? ''
    return { type: 'extension_ui_response', id: pending.id, value }
  }
}
