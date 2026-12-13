import type { SessionStatus, ToolFileDiff, ToolKind } from '@core/protocol'
import {
  extractReasoningHeadline,
  type ChatItem,
  type ChatMessageItem,
  type ChatNoticeItem,
  type ChatToolItem
} from '@core/session-state'
import { normalizePathKey } from './utils'

export { extractReasoningHeadline }

export type ProcessEntry =
  | { kind: 'reasoning'; id: string; text: string; streaming: boolean }
  | { kind: 'tool'; tool: ChatToolItem }

export type DisplayBlock =
  | { kind: 'message'; message: ChatMessageItem }
  | { kind: 'process'; id: string; entries: ProcessEntry[]; active: boolean }
  | { kind: 'notice'; notice: ChatNoticeItem }

export type TurnDiffFileSummary = {
  path: string
  oldPath: string | null
  changeKind: ToolFileDiff['changeKind']
  added: number
  removed: number
  truncated: boolean
  patches: ToolFileDiff[]
}

export type ChatTurn = {
  id: string
  userMessage: ChatMessageItem | null
  blocks: DisplayBlock[]
  finalMessage: ChatMessageItem | null
  workBlocks: DisplayBlock[]
  notices: ChatNoticeItem[]
  changedFiles: TurnDiffFileSummary[]
  totalAdded: number
  totalRemoved: number
  active: boolean
  hasProcess: boolean
  startedAt: number | null
  durationSeconds: number | null
}

export type ProcessSummary = {
  sentence: string
  toolCount: number
  hasReasoning: boolean
  failedCount: number
  cancelledCount: number
  allSucceeded: boolean
}

export function groupChatItems(items: ChatItem[]): DisplayBlock[] {
  const blocks: DisplayBlock[] = []

  const pushProcessEntry = (entry: ProcessEntry, active: boolean): void => {
    const last = blocks[blocks.length - 1]
    if (last && last.kind === 'process') {
      last.entries.push(entry)
      last.active = last.active || active
      return
    }
    const id = entry.kind === 'tool' ? `proc:${entry.tool.id}` : `proc:${entry.id}`
    blocks.push({ kind: 'process', id, entries: [entry], active })
  }

  for (const item of items) {
    if (item.kind === 'notice') {
      blocks.push({ kind: 'notice', notice: item })
      continue
    }

    if (item.kind === 'tool') {
      pushProcessEntry({ kind: 'tool', tool: item }, item.tool.status === 'running')
      continue
    }

    if (item.role === 'assistant') {
      const isReasoningItem =
        Boolean(item.reasoning) || (item.streaming && !item.text && item.channel === 'reasoning')
      if (isReasoningItem) {
        const reasoningActive = item.streaming && !item.text
        pushProcessEntry(
          {
            kind: 'reasoning',
            id: `${item.id}:reasoning`,
            text: item.reasoning,
            streaming: reasoningActive
          },
          reasoningActive
        )
      }
      if (item.text) {
        blocks.push({ kind: 'message', message: item })
      }
      continue
    }

    blocks.push({ kind: 'message', message: item })
  }

  return blocks
}

export function summarizeProcessEntries(
  entries: readonly ProcessEntry[],
  live: boolean
): ProcessSummary {
  const tools = entries
    .filter((e): e is Extract<ProcessEntry, { kind: 'tool' }> => e.kind === 'tool')
    .map((e) => e.tool.tool)
  const hasReasoning = entries.some((e) => e.kind === 'reasoning')
  const failedCount = tools.filter((t) => t.status === 'failed').length
  const cancelledCount = tools.filter((t) => t.status === 'cancelled').length
  const allSucceeded = tools.length > 0 && tools.every((t) => t.status === 'completed')

  if (tools.length === 0) {
    return {
      sentence: hasReasoning ? (live ? 'Thinking' : 'Thought') : 'Activity',
      toolCount: 0,
      hasReasoning,
      failedCount: 0,
      cancelledCount: 0,
      allSucceeded: false
    }
  }

  // A single tool call is more recognizable by its own title than a generic category count
  if (tools.length === 1) {
    const single = tools[0]
    const sentence = hasReasoning
      ? `${live ? 'Thinking' : 'Thought'} · ${single.title}`
      : single.title
    return {
      sentence,
      toolCount: 1,
      hasReasoning,
      failedCount,
      cancelledCount,
      allSucceeded
    }
  }

  const counts = new Map<ToolKind, number>()
  const order: ToolKind[] = []
  for (const tool of tools) {
    const prev = counts.get(tool.kind)
    if (prev === undefined) {
      counts.set(tool.kind, 1)
      order.push(tool.kind)
    } else {
      counts.set(tool.kind, prev + 1)
    }
  }

  const clauses = order.map((kind, idx) => {
    const text = formatToolCategoryClause(kind, counts.get(kind) ?? 1, live)
    return idx === 0 ? text : lowercaseLeadingWord(text)
  })

  const joined = formatClauseList(clauses)
  return {
    sentence: joined,
    toolCount: tools.length,
    hasReasoning,
    failedCount,
    cancelledCount,
    allSucceeded
  }
}

function formatToolCategoryClause(kind: ToolKind, count: number, live: boolean): string {
  const one = count === 1
  if (live) {
    switch (kind) {
      case 'read':
        return one ? 'Reading 1 file' : `Reading ${count} files`
      case 'search':
        return one ? 'Searching 1 time' : `Searching ${count} times`
      case 'list':
        return one ? 'Listing 1 directory' : `Listing ${count} directories`
      case 'command':
        return one ? 'Running 1 command' : `Running ${count} commands`
      case 'file_change':
        return one ? 'Editing 1 file' : `Editing ${count} files`
      case 'web_search':
        return one ? 'Searching the web' : `Searching the web ${count} times`
      case 'todo':
        return one ? 'Updating the plan' : `Updating the plan ${count} times`
      case 'image_gen':
        return one ? 'Generating 1 image' : `Generating ${count} images`
      case 'mcp':
        return one ? 'Using 1 integration' : `Using ${count} integrations`
      case 'agent':
        return one ? 'Running 1 agent' : `Running ${count} agents`
      case 'generic':
        return one ? 'Using 1 tool' : `Using ${count} tools`
    }
  }

  switch (kind) {
    case 'read':
      return one ? 'Read 1 file' : `Read ${count} files`
    case 'search':
      return one ? 'Searched 1 time' : `Searched ${count} times`
    case 'list':
      return one ? 'Listed 1 directory' : `Listed ${count} directories`
    case 'command':
      return one ? 'Ran 1 command' : `Ran ${count} commands`
    case 'file_change':
      return one ? 'Edited 1 file' : `Edited ${count} files`
    case 'web_search':
      return one ? 'Searched the web' : `Searched the web ${count} times`
    case 'todo':
      return one ? 'Updated the plan' : `Updated the plan ${count} times`
    case 'image_gen':
      return one ? 'Generated 1 image' : `Generated ${count} images`
    case 'mcp':
      return one ? 'Used 1 integration' : `Used ${count} integrations`
    case 'agent':
      return one ? 'Ran 1 agent' : `Ran ${count} agents`
    case 'generic':
      return one ? 'Used 1 tool' : `Used ${count} tools`
  }
}

function lowercaseLeadingWord(text: string): string {
  if (!text) return text
  return `${text[0].toLowerCase()}${text.slice(1)}`
}

function formatClauseList(clauses: string[]): string {
  if (clauses.length === 0) return ''
  if (clauses.length === 1) return clauses[0]
  if (clauses.length === 2) return `${clauses[0]} and ${clauses[1]}`
  return `${clauses.slice(0, -1).join(', ')}, and ${clauses[clauses.length - 1]}`
}

function collectTurnDiffFiles(blocks: readonly DisplayBlock[]): {
  files: TurnDiffFileSummary[]
  totalAdded: number
  totalRemoved: number
} {
  const byPath = new Map<string, TurnDiffFileSummary>()

  for (const block of blocks) {
    if (block.kind !== 'process') continue
    for (const entry of block.entries) {
      if (entry.kind !== 'tool') continue
      const detail = entry.tool.tool.detail
      if (detail.kind !== 'file_change') continue

      for (const file of detail.files) {
        const key = normalizePathKey(file.path)
        const existing = byPath.get(key)
        if (existing) {
          existing.added += file.added
          existing.removed += file.removed
          existing.truncated = existing.truncated || file.truncated
          existing.changeKind = file.changeKind
          if (file.oldPath) existing.oldPath = file.oldPath
          existing.patches.push(file)
        } else {
          byPath.set(key, {
            path: file.path,
            oldPath: file.oldPath,
            changeKind: file.changeKind,
            added: file.added,
            removed: file.removed,
            truncated: file.truncated,
            patches: [file]
          })
        }
      }
    }
  }

  const files = [...byPath.values()]
  const totalAdded = files.reduce((sum, f) => sum + f.added, 0)
  const totalRemoved = files.reduce((sum, f) => sum + f.removed, 0)
  return { files, totalAdded, totalRemoved }
}

export function groupChatTurns(
  items: readonly ChatItem[],
  options: {
    status?: SessionStatus
    turnStartedAt?: number | null
  } = {}
): ChatTurn[] {
  const rawTurns: Array<{
    id: string
    userMessage: ChatMessageItem | null
    responseItems: ChatItem[]
  }> = []

  for (const item of items) {
    if (item.kind === 'message' && item.role === 'user') {
      rawTurns.push({ id: item.id, userMessage: item, responseItems: [] })
      continue
    }
    if (rawTurns.length === 0) {
      rawTurns.push({ id: 'turn:leading', userMessage: null, responseItems: [item] })
    } else {
      rawTurns[rawTurns.length - 1].responseItems.push(item)
    }
  }

  return rawTurns.map((raw, index) => {
    const isLastTurn = index === rawTurns.length - 1
    const blocks = groupChatItems(raw.responseItems)
    const notices: ChatNoticeItem[] = []
    const nonNoticeBlocks: DisplayBlock[] = []

    for (const block of blocks) {
      if (block.kind === 'notice') {
        notices.push(block.notice)
      } else {
        nonNoticeBlocks.push(block)
      }
    }

    let finalMessageIdx = -1
    for (let i = nonNoticeBlocks.length - 1; i >= 0; i -= 1) {
      const candidate = nonNoticeBlocks[i]
      if (candidate.kind === 'message' && candidate.message.role === 'assistant') {
        finalMessageIdx = i
        break
      }
    }
    const finalMessage =
      finalMessageIdx >= 0
        ? (nonNoticeBlocks[finalMessageIdx] as Extract<DisplayBlock, { kind: 'message' }>).message
        : null
    const workBlocks =
      finalMessageIdx >= 0
        ? nonNoticeBlocks.filter((_, idx) => idx !== finalMessageIdx)
        : nonNoticeBlocks
    const hasProcess = blocks.some((b) => b.kind === 'process')
    const hasStreamingBlock = blocks.some(
      (b) => (b.kind === 'process' && b.active) || (b.kind === 'message' && b.message.streaming)
    )
    const active = isLastTurn && (options.status === 'running' || hasStreamingBlock)

    const { files: changedFiles, totalAdded, totalRemoved } = collectTurnDiffFiles(blocks)

    // Compute duration strictly from real harness timestamps when available
    let startedAt: number | null =
      isLastTurn && options.turnStartedAt != null
        ? options.turnStartedAt
        : (raw.userMessage?.timestamp ?? raw.responseItems[0]?.timestamp ?? null)
    let endedAt: number | null = null
    for (let i = raw.responseItems.length - 1; i >= 0; i -= 1) {
      const ts = raw.responseItems[i].timestamp
      if (ts !== undefined) {
        endedAt = ts
        break
      }
    }
    if (startedAt !== null && endedAt !== null && endedAt < startedAt) {
      startedAt = endedAt
    }
    const durationSeconds =
      !active && startedAt !== null && endedAt !== null && endedAt > startedAt
        ? Math.max(1, Math.floor((endedAt - startedAt) / 1000))
        : null

    return {
      id: raw.id,
      userMessage: raw.userMessage,
      blocks,
      finalMessage,
      workBlocks,
      notices,
      changedFiles,
      totalAdded,
      totalRemoved,
      active,
      hasProcess,
      startedAt,
      durationSeconds
    }
  })
}
