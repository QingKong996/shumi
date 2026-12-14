import type {
  HistoryEntry,
  NativeChatEditFile,
  ToolCallData,
  ToolStatus,
  ToolTodoItem,
  ToolTodoStatus
} from '../../core'
import {
  collapsedToolInputPrefix,
  editLinesFromContents,
  editLinesFromUnifiedPatch,
  editLinesFromWholeFile,
  finalizeEditFile,
  mcpToolIdentity,
  nativeChatEditFileBaseName,
  unwrapLoginShellCommand
} from '../../core/vendor/orca-tools'
import {
  extractPiContentText,
  extractPiMessageParts,
  isRecord,
  readNumber,
  readRecord,
  readString
} from './protocol-helpers'
import type { PiJsonRecord } from './rpc-transport'

const MAX_TOOL_OUTPUT_CHARS = 64_000
const TODO_TOOL_NAMES = new Set(['update_plan', 'todowrite', 'todo_write'])

function boundOutput(value: string | undefined): string | undefined {
  if (!value) return undefined
  if (value.length <= MAX_TOOL_OUTPUT_CHARS) return value
  return `${value.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… (truncated)`
}

function readDetailOutput(tool: ToolCallData | undefined): string | undefined {
  if (!tool) return undefined
  return 'output' in tool.detail ? tool.detail.output : undefined
}

function extractResultText(result: unknown): string | undefined {
  if (typeof result === 'string') return result
  if (!isRecord(result)) return undefined
  const text = extractPiContentText(result.content)
  if (text) return text
  const output = readString(result.output)
  if (output) return output
  return undefined
}

function extractResultDetails(result: unknown): PiJsonRecord {
  return isRecord(result) ? readRecord(result.details) : {}
}

function buildEditDiffFile(
  path: string,
  args: PiJsonRecord,
  details: PiJsonRecord
): NativeChatEditFile {
  const patch = readString(details.patch)
  if (patch) {
    const parsed = editLinesFromUnifiedPatch(patch)
    if (parsed && parsed.lines.length > 0) {
      return finalizeEditFile({
        path,
        oldPath: null,
        changeKind: 'edited',
        lines: parsed.lines,
        lineNumbersKnown: parsed.lineNumbersKnown,
        truncated: parsed.truncated
      })
    }
  }

  const editsList = Array.isArray(args.edits) ? args.edits : []
  const legacyOld = typeof args.oldText === 'string' ? args.oldText : null
  const legacyNew = typeof args.newText === 'string' ? args.newText : null
  const pairs: Array<{ oldText: string; newText: string }> = []

  for (const item of editsList) {
    if (!isRecord(item)) continue
    if (typeof item.oldText === 'string' && typeof item.newText === 'string') {
      pairs.push({ oldText: item.oldText, newText: item.newText })
    }
  }
  if (pairs.length === 0 && legacyOld !== null && legacyNew !== null) {
    pairs.push({ oldText: legacyOld, newText: legacyNew })
  }

  if (pairs.length > 0) {
    const oldJoined = pairs.map((entry) => entry.oldText).join('\n')
    const newJoined = pairs.map((entry) => entry.newText).join('\n')
    const diff = editLinesFromContents(oldJoined, newJoined)
    return finalizeEditFile({
      path,
      oldPath: null,
      changeKind: 'edited',
      lines: diff.lines,
      lineNumbersKnown: false,
      truncated: diff.truncated
    })
  }

  return finalizeEditFile({
    path,
    oldPath: null,
    changeKind: 'edited',
    lines: [],
    lineNumbersKnown: false
  })
}

function buildWriteDiffFile(path: string, args: PiJsonRecord): NativeChatEditFile {
  const content = typeof args.content === 'string' ? args.content : ''
  const diff = editLinesFromWholeFile(content, 'add')
  return finalizeEditFile({
    path,
    oldPath: null,
    changeKind: 'added',
    lines: diff.lines,
    lineNumbersKnown: true,
    truncated: diff.truncated
  })
}

function normalizeTodoStatus(raw: string | null): ToolTodoStatus {
  const lower = (raw ?? '').toLowerCase()
  if (lower === 'completed' || lower === 'done') return 'completed'
  if (lower === 'in_progress' || lower === 'inprogress' || lower === 'running') {
    return 'in_progress'
  }
  return 'pending'
}

function parseTodoItems(args: PiJsonRecord): ToolTodoItem[] {
  const rawList = Array.isArray(args.todos)
    ? args.todos
    : Array.isArray(args.plan)
      ? args.plan
      : Array.isArray(args.items)
        ? args.items
        : []

  const items: ToolTodoItem[] = []
  for (const entry of rawList) {
    if (!isRecord(entry)) continue
    const text =
      readString(entry.content) ??
      readString(entry.step) ??
      readString(entry.text) ??
      readString(entry.title)
    if (!text) continue
    items.push({
      text,
      status: normalizeTodoStatus(readString(entry.status))
    })
  }
  return items
}

export function normalizePiTool(params: {
  id: string
  toolName: string
  args: unknown
  status: ToolStatus
  result?: unknown
  durationMs?: number | null
  previous?: ToolCallData
}): ToolCallData {
  const { id, toolName, status, previous } = params
  const args = readRecord(params.args)
  const details = extractResultDetails(params.result)
  const durationMs = params.durationMs ?? previous?.durationMs ?? null
  const output = boundOutput(extractResultText(params.result) ?? readDetailOutput(previous))
  const lowerName = toolName.toLowerCase()

  if (lowerName === 'bash' || lowerName === 'powershell') {
    const rawCommand = readString(args.command) ?? ''
    const command = rawCommand ? unwrapLoginShellCommand(rawCommand) : ''
    const exitCode =
      readNumber(details.exitCode) ??
      readNumber(details.exit_code) ??
      (status === 'completed' ? 0 : null)
    const preview = command ? collapsedToolInputPrefix(command) : null
    return {
      id,
      kind: 'command',
      title: preview ? `Run ${preview}` : `Run ${lowerName}`,
      subtitle: null,
      status,
      durationMs,
      detail: {
        kind: 'command',
        command: command || rawCommand || lowerName,
        ...(output ? { output } : {}),
        exitCode
      }
    }
  }

  if (lowerName === 'read') {
    const path = readString(args.path) ?? ''
    const offset = readNumber(args.offset)
    const limit = readNumber(args.limit)
    const range =
      offset !== undefined && limit !== undefined
        ? `${path}:${offset}-${offset + limit - 1}`
        : offset !== undefined
          ? `${path}:${offset}`
          : path
    return {
      id,
      kind: 'read',
      title: path ? `Read ${nativeChatEditFileBaseName(path)}` : 'Read file',
      subtitle: range || null,
      status,
      durationMs,
      detail: {
        kind: 'read',
        path,
        ...(output ? { output } : {})
      }
    }
  }

  if (lowerName === 'edit') {
    const path = readString(args.path) ?? ''
    const file = path ? buildEditDiffFile(path, args, details) : null
    const previousFiles = previous?.detail.kind === 'file_change' ? previous.detail.files : []
    const files = file ? [file] : previousFiles
    return {
      id,
      kind: 'file_change',
      title: path ? `Edit ${nativeChatEditFileBaseName(path)}` : 'Edit file',
      subtitle: path || null,
      status,
      durationMs,
      detail: {
        kind: 'file_change',
        files,
        ...(output ? { output } : {})
      }
    }
  }

  if (lowerName === 'write') {
    const path = readString(args.path) ?? ''
    const file = path ? buildWriteDiffFile(path, args) : null
    const previousFiles = previous?.detail.kind === 'file_change' ? previous.detail.files : []
    const files = file ? [file] : previousFiles
    return {
      id,
      kind: 'file_change',
      title: path ? `Write ${nativeChatEditFileBaseName(path)}` : 'Write file',
      subtitle: path || null,
      status,
      durationMs,
      detail: {
        kind: 'file_change',
        files,
        ...(output ? { output } : {})
      }
    }
  }

  if (lowerName === 'grep' || lowerName === 'find') {
    const query = readString(args.pattern)
    const path = readString(args.path)
    const label = lowerName === 'grep' ? 'Search' : 'Find'
    return {
      id,
      kind: 'search',
      title: query ? `${label} ${collapsedToolInputPrefix(query)}` : `${label} files`,
      subtitle: path,
      status,
      durationMs,
      detail: {
        kind: 'search',
        query,
        path,
        ...(output ? { output } : {})
      }
    }
  }

  if (lowerName === 'ls') {
    const path = readString(args.path) ?? '.'
    return {
      id,
      kind: 'list',
      title: `List ${nativeChatEditFileBaseName(path) || path}`,
      subtitle: path,
      status,
      durationMs,
      detail: {
        kind: 'list',
        path,
        ...(output ? { output } : {})
      }
    }
  }

  if (TODO_TOOL_NAMES.has(lowerName)) {
    const items = parseTodoItems(args)
    if (items.length > 0) {
      const done = items.filter((item) => item.status === 'completed').length
      const explanation = readString(args.explanation)
      return {
        id,
        kind: 'todo',
        title: `Plan (${done}/${items.length})`,
        subtitle: explanation ? collapsedToolInputPrefix(explanation) : null,
        status,
        durationMs,
        detail: {
          kind: 'todo',
          explanation,
          items
        }
      }
    }
  }

  const mcp = mcpToolIdentity(toolName)
  if (mcp) {
    return {
      id,
      kind: 'mcp',
      title: mcp.server ? `${mcp.server}: ${mcp.tool}` : mcp.tool,
      subtitle: null,
      status,
      durationMs,
      detail: {
        kind: 'mcp',
        server: mcp.server,
        tool: mcp.tool,
        arguments: Object.keys(args).length > 0 ? args : undefined,
        ...(output ? { output } : {}),
        ...(status === 'failed' && output ? { error: output } : {})
      }
    }
  }

  return {
    id,
    kind: 'generic',
    title: toolName,
    subtitle: null,
    status,
    durationMs,
    detail: {
      kind: 'generic',
      name: toolName,
      ...(params.args !== undefined ? { input: params.args } : {}),
      ...(output ? { output } : {})
    }
  }
}

export function normalizePiBashExecution(id: string, message: PiJsonRecord): ToolCallData {
  const rawCommand = readString(message.command) ?? ''
  const command = rawCommand ? unwrapLoginShellCommand(rawCommand) : 'bash'
  const cancelled = message.cancelled === true
  const exitCode = readNumber(message.exitCode) ?? null
  const status: ToolStatus = cancelled
    ? 'cancelled'
    : exitCode !== null && exitCode !== 0
      ? 'failed'
      : 'completed'
  const output = boundOutput(readString(message.output) ?? undefined)

  return {
    id,
    kind: 'command',
    title: `Run ${collapsedToolInputPrefix(command)}`,
    subtitle: null,
    status,
    durationMs: null,
    detail: {
      kind: 'command',
      command,
      ...(output ? { output } : {}),
      exitCode
    }
  }
}

export function historyFromPiMessages(rawMessages: unknown): HistoryEntry[] {
  if (!Array.isArray(rawMessages)) return []

  const resultsById = new Map<string, PiJsonRecord>()
  for (const item of rawMessages) {
    if (!isRecord(item) || item.role !== 'toolResult') continue
    const toolCallId = readString(item.toolCallId)
    if (toolCallId) {
      resultsById.set(toolCallId, item)
    }
  }

  const entries: HistoryEntry[] = []
  let index = 0

  for (const item of rawMessages) {
    if (!isRecord(item)) continue
    const role = readString(item.role)
    const timestamp = readNumber(item.timestamp)
    index += 1

    if (role === 'user') {
      const text = extractPiContentText(item.content)
      if (!text) continue
      entries.push({
        type: 'message',
        id: `pi-hist-user-${index}`,
        role: 'user',
        content: [{ type: 'text', text }],
        ...(timestamp !== undefined ? { timestamp } : {})
      })
      continue
    }

    if (role === 'assistant') {
      const parts = extractPiMessageParts(item.content)
      if (parts.length > 0) {
        entries.push({
          type: 'message',
          id: `pi-hist-assistant-${index}`,
          role: 'assistant',
          content: parts,
          ...(timestamp !== undefined ? { timestamp } : {})
        })
      }

      const blocks = Array.isArray(item.content) ? item.content : []
      for (const block of blocks) {
        if (!isRecord(block) || block.type !== 'toolCall') continue
        const callId = readString(block.id) ?? `pi-hist-tool-${index}`
        const toolName = readString(block.name) ?? 'tool'
        const toolResult = resultsById.get(callId)
        const isError = toolResult?.isError === true
        const toolStatus: ToolStatus = toolResult ? (isError ? 'failed' : 'completed') : 'completed'
        const tool = normalizePiTool({
          id: callId,
          toolName,
          args: block.arguments,
          status: toolStatus,
          result: toolResult
        })
        entries.push({
          type: 'tool',
          tool,
          ...(timestamp !== undefined ? { timestamp } : {})
        })
      }
      continue
    }

    if (role === 'bashExecution') {
      entries.push({
        type: 'tool',
        tool: normalizePiBashExecution(`pi-hist-bash-${index}`, item),
        ...(timestamp !== undefined ? { timestamp } : {})
      })
      continue
    }

    if (role === 'compactionSummary' || role === 'branchSummary') {
      const summary = readString(item.summary)
      if (!summary) continue
      entries.push({
        type: 'message',
        id: `pi-hist-${role}-${index}`,
        role: 'system',
        content: [{ type: 'text', text: summary }],
        ...(timestamp !== undefined ? { timestamp } : {})
      })
      continue
    }

    if (role === 'custom' && item.display === true) {
      const text = extractPiContentText(item.content)
      if (!text) continue
      entries.push({
        type: 'message',
        id: `pi-hist-custom-${index}`,
        role: 'system',
        content: [{ type: 'text', text }],
        ...(timestamp !== undefined ? { timestamp } : {})
      })
    }
  }

  return entries
}
