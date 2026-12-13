import type {
  MessageContentPart,
  MessageRole,
  SessionActivity,
  ShumiEventPayload,
  ToolCallData
} from '../../core'
import { extractReasoningHeadline } from '../../core/session-state'
import type { JsonlRecord } from './jsonl-rpc'
import { readRecord, readString } from './protocol-helpers'
import {
  codexMessageRole,
  extractItemText,
  readTurnId,
  type CodexTurnStatus
} from './session-parsers'
import {
  appendCodexToolOutput,
  applyCodexFileChangePatch,
  classifyCodexNonMessageItem,
  codexItemToolStatus,
  normalizeCodexPlanUpdate,
  normalizeCodexTool
} from './tool-normalizer'

type ActiveMessage = {
  id: string
  role: MessageRole
  text: string
  reasoning: string
}

export class CodexStreamTracker {
  private readonly activeMessages = new Map<string, ActiveMessage>()
  private readonly activeTools = new Map<string, ToolCallData>()
  private readonly startedPlanIds = new Set<string>()
  private currentActivity: SessionActivity | null = null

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

  openItem(params: unknown): void {
    const item = readRecord(readRecord(params).item)
    const itemId = readString(item.id)
    if (!itemId) return

    const type = readString(item.type) ?? 'unknown'
    const role = codexMessageRole(type)
    if (role) {
      this.ensureMessage(itemId, role, type === 'reasoning' ? 'reasoning' : undefined)
      this.appendInitialMessageContent(itemId, item, type)
      if (type === 'reasoning') {
        const text = this.activeMessages.get(itemId)?.reasoning ?? ''
        this.setActivity({ kind: 'thinking', label: extractReasoningHeadline(text) })
      } else if (type === 'agentMessage' || type === 'plan') {
        this.setActivity({ kind: 'responding', label: null })
      }
      return
    }

    if (type === 'contextCompaction') {
      this.setActivity({ kind: 'compacting', label: 'Compacting context' })
    }

    const classified = classifyCodexNonMessageItem(item)
    if (classified.kind === 'ignore') return
    if (classified.kind === 'diagnostic') {
      this.emit({ type: 'diagnostic', level: 'info', message: classified.message })
      return
    }

    const previous = this.activeTools.get(itemId)
    const tool = normalizeCodexTool(item, 'running', previous)
    this.activeTools.set(itemId, tool)
    this.emit({ type: previous ? 'tool.updated' : 'tool.started', tool })
    this.setActivity({ kind: 'tool', label: tool.title })
  }

  closeItem(params: unknown): void {
    const item = readRecord(readRecord(params).item)
    const itemId = readString(item.id)
    if (!itemId) return

    const type = readString(item.type) ?? 'unknown'
    const role = codexMessageRole(type)
    if (role) {
      const message = this.ensureMessage(itemId, role)
      const itemText = extractItemText(item, type)
      const text = type === 'reasoning' ? message.text : (itemText ?? message.text)
      const reasoning = type === 'reasoning' ? (itemText ?? message.reasoning) : message.reasoning
      this.completeMessage(itemId, role, reasoning, text)
      if (type === 'reasoning') {
        this.clearActivityIfKind('thinking')
      } else if (type === 'agentMessage' || type === 'plan') {
        this.clearActivityIfKind('responding')
      }
      return
    }

    if (type === 'contextCompaction') {
      this.clearActivityIfKind('compacting')
    }

    const classified = classifyCodexNonMessageItem(item)
    if (classified.kind !== 'tool') return

    const previous = this.activeTools.get(itemId)
    const completed = normalizeCodexTool(item, codexItemToolStatus(item), previous)
    this.activeTools.delete(itemId)
    this.emit({ type: 'tool.completed', tool: completed })
    if (this.currentActivity?.kind === 'tool') {
      const nextRunning = [...this.activeTools.values()]
        .reverse()
        .find((entry) => entry.status === 'running')
      this.setActivity(nextRunning ? { kind: 'tool', label: nextRunning.title } : null)
    }
  }

  appendItemDelta(params: unknown, channel: 'text' | 'reasoning'): void {
    const record = readRecord(params)
    const itemId = readString(record.itemId)
    const delta = readString(record.delta)
    if (!itemId || delta === null) return

    const message = this.ensureMessage(itemId, 'assistant', channel)
    if (channel === 'reasoning') {
      message.reasoning += delta
      const headline = extractReasoningHeadline(message.reasoning)
      this.setActivity({
        kind: 'thinking',
        label:
          headline ??
          (this.currentActivity?.kind === 'thinking' ? this.currentActivity.label : null)
      })
    } else {
      message.text += delta
      this.setActivity({ kind: 'responding', label: null })
    }

    this.emit({ type: 'message.delta', messageId: itemId, channel, delta })
  }

  appendReasoningPartBreak(params: unknown): void {
    const record = readRecord(params)
    const itemId = readString(record.itemId)
    if (!itemId) return

    const message = this.ensureMessage(itemId, 'assistant', 'reasoning')
    if (!message.reasoning) return
    message.reasoning += '\n\n'
    this.emit({ type: 'message.delta', messageId: itemId, channel: 'reasoning', delta: '\n\n' })
  }

  appendToolDelta(params: unknown): void {
    const record = readRecord(params)
    const itemId = readString(record.itemId)
    const delta =
      readString(record.delta) ??
      readString(record.message) ??
      readString(record.text) ??
      readString(record.progress)
    if (!itemId || delta === null) return

    const existing =
      this.activeTools.get(itemId) ??
      ({
        id: itemId,
        kind: 'generic',
        title: 'Tool',
        status: 'running',
        detail: { kind: 'generic', name: 'tool', output: '' }
      } satisfies ToolCallData)

    const updated = appendCodexToolOutput(existing, delta)
    this.activeTools.set(itemId, updated)
    this.emit({ type: 'tool.updated', tool: updated })
  }

  updateToolPatch(params: unknown): void {
    const record = readRecord(params)
    const itemId = readString(record.itemId)
    if (!itemId) return

    const updated = applyCodexFileChangePatch(itemId, record.changes, this.activeTools.get(itemId))
    this.activeTools.set(itemId, updated)
    this.emit({ type: 'tool.updated', tool: updated })
  }

  updateTurnPlan(params: unknown, activeTurnId: string | null): void {
    const record = readRecord(params)
    const turnId = readTurnId(record) ?? activeTurnId
    if (!turnId) return

    const tool = normalizeCodexPlanUpdate(turnId, record, 'running')
    if (!tool) return

    const alreadyStarted = this.startedPlanIds.has(tool.id)
    this.startedPlanIds.add(tool.id)

    if (tool.status === 'completed') {
      this.activeTools.delete(tool.id)
      this.emit({ type: 'tool.completed', tool })
      return
    }

    this.activeTools.set(tool.id, tool)
    this.emit({ type: alreadyStarted ? 'tool.updated' : 'tool.started', tool })
  }

  closeRemaining(status: CodexTurnStatus): void {
    for (const [itemId, message] of [...this.activeMessages]) {
      this.completeMessage(itemId, message.role, message.reasoning, message.text)
    }
    const toolStatus =
      status === 'cancelled' ? 'cancelled' : status === 'failed' ? 'failed' : 'completed'
    for (const [itemId, tool] of [...this.activeTools]) {
      this.activeTools.delete(itemId)
      this.emit({
        type: 'tool.completed',
        tool: { ...tool, status: toolStatus }
      })
    }
  }

  private appendInitialMessageContent(itemId: string, item: JsonlRecord, type: string): void {
    const text = extractItemText(item, type)
    if (!text) return

    const channel = type === 'reasoning' ? 'reasoning' : 'text'
    const message = this.ensureMessage(itemId, codexMessageRole(type) ?? 'assistant', channel)
    if (channel === 'reasoning') {
      message.reasoning += text
    } else {
      message.text += text
    }

    this.emit({ type: 'message.delta', messageId: itemId, channel, delta: text })
  }

  private ensureMessage(
    itemId: string,
    role: MessageRole,
    channel?: 'text' | 'reasoning'
  ): ActiveMessage {
    const existing = this.activeMessages.get(itemId)
    if (existing) return existing

    const created: ActiveMessage = { id: itemId, role, text: '', reasoning: '' }
    this.activeMessages.set(itemId, created)
    this.emit({
      type: 'message.started',
      messageId: itemId,
      role,
      ...(channel ? { channel } : {})
    })
    return created
  }

  private completeMessage(
    itemId: string,
    role: MessageRole,
    reasoning: string,
    text: string
  ): void {
    const content: MessageContentPart[] = [
      ...(reasoning ? [{ type: 'reasoning' as const, text: reasoning }] : []),
      ...(text ? [{ type: 'text' as const, text }] : [])
    ]
    this.activeMessages.delete(itemId)
    this.emit({ type: 'message.completed', messageId: itemId, role, content })
  }
}
