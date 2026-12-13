import type {
  HistoryEntry,
  MessageContentPart,
  MessageRole,
  PendingPromptRequest,
  SessionActivity,
  SessionSettings,
  SessionStatus,
  ShumiEvent,
  TokenUsage,
  ToolCallData
} from './protocol'

export type ChatMessageItem = {
  kind: 'message'
  id: string
  role: MessageRole
  text: string
  reasoning: string
  streaming: boolean
  channel?: 'text' | 'reasoning'
  timestamp?: number
}

export type ChatToolItem = {
  kind: 'tool'
  id: string
  tool: ToolCallData
  timestamp?: number
}

export type ChatNoticeItem = {
  kind: 'notice'
  id: string
  level: 'info' | 'warning' | 'error'
  message: string
  timestamp?: number
}

export type ChatItem = ChatMessageItem | ChatToolItem | ChatNoticeItem

export type SessionViewState = {
  items: ChatItem[]
  pendingRequests: PendingPromptRequest[]
  status: SessionStatus
  activity: SessionActivity | null
  settings: SessionSettings
  usage: TokenUsage | null
  turnStartedAt: number | null
}

export function extractReasoningHeadline(text: string): string | null {
  const lines = text.split(/\r?\n/)
  let latestHeading: string | null = null
  let firstLine: string | null = null

  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (!firstLine) {
      firstLine = trimmed
    }
    const boldMatch = /^\*\*(.+?)\*\*$/.exec(trimmed)
    if (boldMatch?.[1]?.trim()) {
      latestHeading = boldMatch[1].trim()
      continue
    }
    const hashMatch = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (hashMatch?.[1]?.trim()) {
      latestHeading = hashMatch[1].trim()
    }
  }

  const chosen = latestHeading ?? firstLine
  if (!chosen) return null
  if (/^\*\*/.test(chosen) && !/\*\*.+\*\*/.test(chosen)) {
    return null
  }
  const clean = chosen
    .replace(/^(?:#{1,6}|[-*+])\s+/, '')
    .replace(/^\*\*(.+)\*\*$/, '$1')
    .replace(/^`(.+)`$/, '$1')
    .trim()
  if (!clean) return null
  return clean.length > 88 ? `${clean.slice(0, 87).trimEnd()}…` : clean
}

function splitMessageParts(parts: MessageContentPart[]): { text: string; reasoning: string } {
  const texts: string[] = []
  const reasonings: string[] = []

  for (const part of parts) {
    if (part.type === 'text' && part.text) {
      texts.push(part.text)
    } else if (part.type === 'reasoning' && part.text) {
      reasonings.push(part.text)
    }
  }

  return {
    text: texts.join('\n'),
    reasoning: reasonings.join('\n')
  }
}

export function cloneSettings(settings: SessionSettings): SessionSettings {
  return {
    model: settings.model,
    effort: settings.effort,
    values: { ...settings.values }
  }
}

function cloneToolDetail(detail: ToolCallData['detail']): ToolCallData['detail'] {
  switch (detail.kind) {
    case 'command':
      return {
        ...detail,
        ...(detail.actions ? { actions: [...detail.actions] } : {})
      }
    case 'read':
    case 'list':
      return {
        ...detail,
        ...(detail.paths ? { paths: [...detail.paths] } : {})
      }
    case 'search':
      return {
        ...detail,
        ...(detail.queries ? { queries: [...detail.queries] } : {}),
        ...(detail.paths ? { paths: [...detail.paths] } : {})
      }
    case 'file_change':
      return {
        ...detail,
        files: detail.files.map((f) => ({
          ...f,
          lines: f.lines.map((l) => ({ ...l }))
        }))
      }
    case 'web_search':
      return {
        ...detail,
        ...(detail.queries ? { queries: [...detail.queries] } : {}),
        ...(detail.results ? { results: detail.results.map((r) => ({ ...r })) } : {})
      }
    case 'todo':
      return {
        ...detail,
        items: detail.items.map((item) => ({ ...item }))
      }
    case 'agent':
      return {
        ...detail,
        ...(detail.receiverIds ? { receiverIds: [...detail.receiverIds] } : {}),
        ...(detail.agents ? { agents: detail.agents.map((a) => ({ ...a })) } : {})
      }
    case 'image_gen':
    case 'mcp':
    case 'generic':
      return { ...detail }
  }
}

function cloneTool(tool: ToolCallData): ToolCallData {
  return {
    ...tool,
    detail: cloneToolDetail(tool.detail)
  }
}

export function applySessionEvents(
  state: SessionViewState,
  events: readonly ShumiEvent[]
): SessionViewState {
  if (events.length === 0) return state

  let items = state.items
  let itemsCopied = false
  const clonedItemIndices = new Set<number>()
  let itemIndex: Map<string, number> | null = null

  const ensureItemsCopy = (): ChatItem[] => {
    if (!itemsCopied) {
      items = state.items.slice()
      itemsCopied = true
    }
    return items
  }

  const getIndexMap = (): Map<string, number> | null => {
    if (itemIndex) return itemIndex
    if (events.length <= 8) return null
    itemIndex = new Map<string, number>()
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i]
      if (entry.kind === 'message') {
        itemIndex.set(`msg:${entry.id}`, i)
      } else if (entry.kind === 'tool') {
        itemIndex.set(`tool:${entry.id}`, i)
      }
    }
    return itemIndex
  }

  const findItemIndex = (kind: 'message' | 'tool', id: string): number => {
    const map = getIndexMap()
    if (map) {
      return map.get(kind === 'message' ? `msg:${id}` : `tool:${id}`) ?? -1
    }
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const entry = items[i]
      if (entry.kind === kind && entry.id === id) return i
    }
    return -1
  }

  const ensureMessage = (
    id: string,
    role: MessageRole,
    timestamp: number,
    channel?: 'text' | 'reasoning'
  ): ChatMessageItem => {
    const idx = findItemIndex('message', id)
    const list = ensureItemsCopy()
    if (idx >= 0) {
      if (!clonedItemIndices.has(idx)) {
        list[idx] = { ...(list[idx] as ChatMessageItem) }
        clonedItemIndices.add(idx)
      }
      const existing = list[idx] as ChatMessageItem
      if (channel) {
        existing.channel = channel
      }
      return existing
    }
    const created: ChatMessageItem = {
      kind: 'message',
      id,
      role,
      text: '',
      reasoning: '',
      streaming: true,
      ...(channel ? { channel } : {}),
      timestamp
    }
    const nextIdx = list.length
    list.push(created)
    clonedItemIndices.add(nextIdx)
    itemIndex?.set(`msg:${id}`, nextIdx)
    return created
  }

  const upsertTool = (tool: ToolCallData, timestamp: number): void => {
    const idx = findItemIndex('tool', tool.id)
    const list = ensureItemsCopy()
    if (idx >= 0) {
      const prev = list[idx] as ChatToolItem
      list[idx] = {
        ...prev,
        tool: cloneTool(tool)
      }
      clonedItemIndices.add(idx)
      return
    }
    const nextIdx = list.length
    list.push({
      kind: 'tool',
      id: tool.id,
      tool: cloneTool(tool),
      timestamp
    })
    clonedItemIndices.add(nextIdx)
    itemIndex?.set(`tool:${tool.id}`, nextIdx)
  }

  const pushNotice = (
    id: string,
    level: 'info' | 'warning' | 'error',
    message: string,
    timestamp: number
  ): void => {
    ensureItemsCopy().push({
      kind: 'notice',
      id,
      level,
      message,
      timestamp
    })
  }

  let pendingMap: Map<string, PendingPromptRequest> | undefined
  const ensurePendingMap = (): Map<string, PendingPromptRequest> => {
    if (!pendingMap) {
      pendingMap = new Map(state.pendingRequests.map((req) => [req.requestId, req]))
    }
    return pendingMap
  }

  let status: SessionStatus = state.status
  let activity: SessionActivity | null = state.activity
  let settings = state.settings
  let usage: TokenUsage | null = state.usage
  let turnStartedAt: number | null = state.turnStartedAt

  for (const event of events) {
    const { payload, timestamp } = event
    switch (payload.type) {
      case 'session.started':
      case 'session.settings':
        settings = cloneSettings(payload.settings)
        break
      case 'session.status':
        status = payload.status
        if (payload.status === 'running') {
          turnStartedAt = turnStartedAt ?? timestamp
        } else {
          activity = null
          turnStartedAt = null
        }
        break
      case 'activity.updated':
        activity = payload.activity
          ? {
              ...payload.activity,
              startedAt: payload.activity.startedAt ?? timestamp
            }
          : null
        break
      case 'session.ended':
        status = 'ended'
        activity = null
        turnStartedAt = null
        if (payload.message) {
          pushNotice(
            event.id,
            payload.reason === 'stopped' ? 'info' : 'error',
            payload.message,
            timestamp
          )
        }
        break
      case 'turn.started':
        status = 'running'
        turnStartedAt = timestamp
        break
      case 'turn.completed':
        status = 'idle'
        activity = null
        turnStartedAt = null
        if (payload.status === 'failed' && payload.message) {
          pushNotice(event.id, 'error', payload.message, timestamp)
        }
        break
      case 'message.started': {
        const msg = ensureMessage(payload.messageId, payload.role, timestamp, payload.channel)
        msg.streaming = true
        break
      }
      case 'message.delta': {
        const msg = ensureMessage(payload.messageId, 'assistant', timestamp, payload.channel)
        if (payload.channel === 'reasoning') {
          msg.reasoning += payload.delta
        } else {
          msg.text += payload.delta
        }
        break
      }
      case 'message.completed': {
        const msg = ensureMessage(payload.messageId, payload.role, timestamp)
        const { text, reasoning } = splitMessageParts(payload.content)
        if (text) msg.text = text
        if (reasoning) msg.reasoning = reasoning
        msg.streaming = false
        break
      }
      case 'tool.started':
      case 'tool.updated':
      case 'tool.completed':
        upsertTool(payload.tool, timestamp)
        break
      case 'request.opened':
        ensurePendingMap().set(payload.requestId, {
          requestId: payload.requestId,
          kind: payload.kind,
          title: payload.title,
          detail: payload.detail,
          questions: payload.questions
        })
        break
      case 'request.closed':
        ensurePendingMap().delete(payload.requestId)
        break
      case 'usage.updated':
        usage = { ...(usage ?? {}), ...payload.usage }
        break
      case 'diagnostic':
        pushNotice(event.id, payload.level, payload.message, timestamp)
        break
    }
  }

  const nextPending: PendingPromptRequest[] =
    pendingMap !== undefined
      ? [...(pendingMap as Map<string, PendingPromptRequest>).values()]
      : state.pendingRequests

  return {
    items,
    pendingRequests: nextPending,
    status,
    activity,
    settings,
    usage,
    turnStartedAt
  }
}

export function buildSessionView(
  history: HistoryEntry[],
  events: ShumiEvent[],
  initialSettings: SessionSettings,
  initialStatus: SessionStatus = 'idle',
  initialUsage: TokenUsage | null = null
): SessionViewState {
  const items: ChatItem[] = []

  for (const entry of history) {
    if (entry.type === 'message') {
      const { text, reasoning } = splitMessageParts(entry.content)
      items.push({
        kind: 'message',
        id: entry.id,
        role: entry.role,
        text,
        reasoning,
        streaming: false,
        ...(reasoning && !text ? { channel: 'reasoning' as const } : {}),
        timestamp: entry.timestamp
      })
    } else {
      items.push({
        kind: 'tool',
        id: entry.tool.id,
        tool: cloneTool(entry.tool),
        timestamp: entry.timestamp
      })
    }
  }

  const base: SessionViewState = {
    items,
    pendingRequests: [],
    status: initialStatus,
    activity: null,
    settings: cloneSettings(initialSettings),
    usage: initialUsage,
    turnStartedAt: null
  }

  return applySessionEvents(base, events)
}
