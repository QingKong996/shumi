import type {
  MessageContentPart,
  SessionActivity,
  ShumiEventPayload,
  ToolCallData
} from '../../core'
import { extractReasoningHeadline } from '../../core/session-state'
import {
  extractPiContentText,
  extractPiMessageParts,
  readNumber,
  readRecord,
  readString
} from './protocol-helpers'
import type { PiJsonRecord } from './rpc-transport'
import { normalizePiBashExecution, normalizePiTool } from './tool-normalizer'

type ActiveAssistantMessage = {
  id: string
  started: boolean
  text: string
  reasoning: string
}

export class PiStreamTracker {
  private readonly activeTools = new Map<string, ToolCallData>()
  private readonly activeToolArgs = new Map<string, unknown>()
  private currentAssistant: ActiveAssistantMessage | null = null
  private currentActivity: SessionActivity | null = null
  private messageCounter = 0

  constructor(private readonly emit: (payload: ShumiEventPayload) => void) {}

  get activity(): SessionActivity | null {
    return this.currentActivity
  }

  setActivity(next: SessionActivity | null): void {
    const normalized: SessionActivity | null = next
      ? {
          kind: next.kind,
          label: next.label ?? null,
          startedAt:
            next.startedAt ??
            (this.currentActivity?.kind === next.kind ? this.currentActivity.startedAt : Date.now())
        }
      : null

    if (
      this.currentActivity?.kind === normalized?.kind &&
      (this.currentActivity?.label ?? null) === (normalized?.label ?? null)
    ) {
      return
    }
    this.currentActivity = normalized
    this.emit({ type: 'activity.updated', activity: normalized ? { ...normalized } : null })
  }

  clearActivityIfKind(kind: SessionActivity['kind']): void {
    if (this.currentActivity?.kind === kind) {
      this.setActivity(null)
    }
  }

  handleMessageStart(message: PiJsonRecord): void {
    const role = readString(message.role)
    if (role !== 'assistant') return
    this.currentAssistant = {
      id: `pi-msg-${++this.messageCounter}`,
      started: false,
      text: '',
      reasoning: ''
    }
  }

  handleMessageUpdate(eventRecord: PiJsonRecord): void {
    const sub = readRecord(eventRecord.assistantMessageEvent)
    const subType = readString(sub.type)
    if (!subType) return

    switch (subType) {
      case 'thinking_start': {
        this.ensureAssistantStarted('reasoning')
        this.setActivity({ kind: 'thinking', label: null })
        return
      }
      case 'thinking_delta': {
        const delta = typeof sub.delta === 'string' ? sub.delta : ''
        if (!delta) return
        const assistant = this.ensureAssistantStarted('reasoning')
        assistant.reasoning += delta
        const headline = extractReasoningHeadline(assistant.reasoning)
        this.setActivity({
          kind: 'thinking',
          label:
            headline ??
            (this.currentActivity?.kind === 'thinking' ? this.currentActivity.label : null)
        })
        this.emit({
          type: 'message.delta',
          messageId: assistant.id,
          channel: 'reasoning',
          delta
        })
        return
      }
      case 'thinking_end': {
        this.clearActivityIfKind('thinking')
        return
      }
      case 'text_start': {
        this.ensureAssistantStarted('text')
        this.setActivity({ kind: 'responding', label: null })
        return
      }
      case 'text_delta': {
        const delta = typeof sub.delta === 'string' ? sub.delta : ''
        if (!delta) return
        const assistant = this.ensureAssistantStarted('text')
        assistant.text += delta
        this.setActivity({ kind: 'responding', label: null })
        this.emit({
          type: 'message.delta',
          messageId: assistant.id,
          channel: 'text',
          delta
        })
        return
      }
      case 'text_end': {
        this.clearActivityIfKind('responding')
        return
      }
      default:
        return
    }
  }

  handleMessageEnd(message: PiJsonRecord): void {
    const role = readString(message.role)
    if (role === 'user') {
      const text = extractPiContentText(message.content)
      if (!text) return
      const id = `pi-user-${++this.messageCounter}`
      this.emit({ type: 'message.started', messageId: id, role: 'user', channel: 'text' })
      this.emit({
        type: 'message.completed',
        messageId: id,
        role: 'user',
        content: [{ type: 'text', text }]
      })
      return
    }

    if (role === 'bashExecution') {
      const tool = normalizePiBashExecution(`pi-bash-${++this.messageCounter}`, message)
      this.emit({ type: 'tool.completed', tool })
      return
    }

    if (role !== 'assistant') return

    const assistant = this.currentAssistant
    this.currentAssistant = null
    this.clearActivityIfKind('thinking')
    this.clearActivityIfKind('responding')

    const authoritativeParts = extractPiMessageParts(message.content)
    const fallbackParts: MessageContentPart[] = assistant
      ? [
          ...(assistant.reasoning
            ? [{ type: 'reasoning' as const, text: assistant.reasoning }]
            : []),
          ...(assistant.text ? [{ type: 'text' as const, text: assistant.text }] : [])
        ]
      : []

    const parts = authoritativeParts.length > 0 ? authoritativeParts : fallbackParts
    if (parts.length === 0 && !assistant?.started) {
      return
    }

    const messageId = assistant?.id ?? `pi-msg-${++this.messageCounter}`
    if (!assistant?.started) {
      this.emit({ type: 'message.started', messageId, role: 'assistant' })
    }
    this.emit({
      type: 'message.completed',
      messageId,
      role: 'assistant',
      content: parts
    })
  }

  handleToolStart(record: PiJsonRecord): void {
    const toolCallId = readString(record.toolCallId)
    const toolName = readString(record.toolName)
    if (!toolCallId || !toolName) return

    const previous = this.activeTools.get(toolCallId)
    if (record.args !== undefined) {
      this.activeToolArgs.set(toolCallId, record.args)
    }
    const tool = normalizePiTool({
      id: toolCallId,
      toolName,
      args: record.args ?? this.activeToolArgs.get(toolCallId),
      status: 'running',
      previous
    })
    this.activeTools.set(toolCallId, tool)
    this.emit({ type: previous ? 'tool.updated' : 'tool.started', tool })
    this.setActivity({ kind: 'tool', label: tool.title })
  }

  handleToolUpdate(record: PiJsonRecord): void {
    const toolCallId = readString(record.toolCallId)
    const toolName = readString(record.toolName)
    if (!toolCallId || !toolName) return

    const previous = this.activeTools.get(toolCallId)
    if (record.args !== undefined) {
      this.activeToolArgs.set(toolCallId, record.args)
    }
    const tool = normalizePiTool({
      id: toolCallId,
      toolName,
      args: record.args ?? this.activeToolArgs.get(toolCallId),
      status: 'running',
      result: record.partialResult,
      previous
    })
    this.activeTools.set(toolCallId, tool)
    this.emit({ type: previous ? 'tool.updated' : 'tool.started', tool })
  }

  handleToolEnd(record: PiJsonRecord): void {
    const toolCallId = readString(record.toolCallId)
    const toolName = readString(record.toolName)
    if (!toolCallId || !toolName) return

    const previous = this.activeTools.get(toolCallId)
    const cachedArgs = this.activeToolArgs.get(toolCallId)
    const isError = record.isError === true
    const durationMs = readNumber(record.durationMs) ?? null
    const tool = normalizePiTool({
      id: toolCallId,
      toolName,
      args: record.args ?? cachedArgs,
      status: isError ? 'failed' : 'completed',
      result: record.result,
      durationMs,
      previous
    })
    this.activeTools.delete(toolCallId)
    this.activeToolArgs.delete(toolCallId)
    this.emit({ type: 'tool.completed', tool })

    if (this.currentActivity?.kind === 'tool') {
      const nextRunning = [...this.activeTools.values()]
        .reverse()
        .find((entry) => entry.status === 'running')
      this.setActivity(nextRunning ? { kind: 'tool', label: nextRunning.title } : null)
    }
  }

  closeRemaining(status: 'completed' | 'failed' | 'cancelled'): void {
    if (this.currentAssistant?.started) {
      const assistant = this.currentAssistant
      const content: MessageContentPart[] = [
        ...(assistant.reasoning ? [{ type: 'reasoning' as const, text: assistant.reasoning }] : []),
        ...(assistant.text ? [{ type: 'text' as const, text: assistant.text }] : [])
      ]
      this.emit({
        type: 'message.completed',
        messageId: assistant.id,
        role: 'assistant',
        content
      })
    }
    this.currentAssistant = null

    const toolStatus =
      status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'completed'
    for (const [id, tool] of [...this.activeTools]) {
      this.activeTools.delete(id)
      this.activeToolArgs.delete(id)
      this.emit({ type: 'tool.completed', tool: { ...tool, status: toolStatus } })
    }
  }

  private ensureAssistantStarted(channel: 'text' | 'reasoning'): ActiveAssistantMessage {
    if (!this.currentAssistant) {
      this.currentAssistant = {
        id: `pi-msg-${++this.messageCounter}`,
        started: false,
        text: '',
        reasoning: ''
      }
    }
    if (!this.currentAssistant.started) {
      this.currentAssistant.started = true
      this.emit({
        type: 'message.started',
        messageId: this.currentAssistant.id,
        role: 'assistant',
        channel
      })
    }
    return this.currentAssistant
  }
}
