import type {
  ToolAgentState,
  ToolCallData,
  ToolFileDiff,
  ToolTodoItem,
  ToolTodoStatus
} from '../../core/protocol'
import {
  collapsedToolInputPrefix,
  editFilesFromBeginPatch,
  editFilesFromPatchText,
  editLinesFromUnifiedPatch,
  editLinesFromWholeFile,
  finalizeEditFile,
  nativeChatEditFileBaseName,
  type NativeChatEditChangeKind
} from '../../core/vendor/orca-tools'
import type { JsonlRecord } from './jsonl-rpc'
import { isRecord, readNumber, readRecord, readString } from './protocol-helpers'

const MAX_TOOL_OUTPUT_CHARS = 32_000

export function parseFileChanges(value: unknown): ToolFileDiff[] {
  if (typeof value === 'string') {
    const beginFiles = editFilesFromBeginPatch(value)
    if (beginFiles.length > 0) return beginFiles
    return editFilesFromPatchText(value, null) ?? []
  }
  if (!Array.isArray(value)) return []

  const files: ToolFileDiff[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const path = readString(entry.path)
    if (!path) continue

    const rawKind = entry.kind
    let changeKind: NativeChatEditChangeKind = 'edited'
    let movePath: string | null = null

    if (typeof rawKind === 'string') {
      if (rawKind === 'add') changeKind = 'added'
      else if (rawKind === 'delete') changeKind = 'deleted'
      else if (rawKind === 'rename') changeKind = 'renamed'
    } else if (isRecord(rawKind)) {
      const kindType = readString(rawKind.type)
      if (kindType === 'add') changeKind = 'added'
      else if (kindType === 'delete') changeKind = 'deleted'
      else if (kindType === 'update') {
        movePath = readString(rawKind.move_path) ?? readString(rawKind.movePath)
        changeKind = movePath ? 'renamed' : 'edited'
      }
    }

    const diffText = readString(entry.diff)
    if (diffText) {
      const fromBegin = editFilesFromBeginPatch(diffText)
      if (fromBegin.length > 0) {
        files.push(...fromBegin)
        continue
      }
      const unified = editLinesFromUnifiedPatch(diffText)
      if (unified) {
        files.push(
          finalizeEditFile({
            path: movePath ?? path,
            oldPath: movePath ? path : null,
            changeKind,
            lines: unified.lines,
            lineNumbersKnown: unified.lineNumbersKnown,
            truncated: unified.truncated
          })
        )
        continue
      }
      if (changeKind === 'added' || changeKind === 'deleted') {
        const whole = editLinesFromWholeFile(diffText, changeKind === 'added' ? 'add' : 'del')
        files.push(
          finalizeEditFile({
            path,
            oldPath: null,
            changeKind,
            lines: whole.lines,
            lineNumbersKnown: true,
            truncated: whole.truncated
          })
        )
        continue
      }
    }

    files.push(
      finalizeEditFile({
        path: movePath ?? path,
        oldPath: movePath ? path : null,
        changeKind,
        lines: [],
        lineNumbersKnown: false
      })
    )
  }

  return files
}

export function summarizeFileChanges(files: ToolFileDiff[]): string {
  if (files.length === 0) return 'Edit files'
  if (files.length === 1) {
    const file = files[0]
    const verb =
      file.changeKind === 'added'
        ? 'Create'
        : file.changeKind === 'deleted'
          ? 'Delete'
          : file.changeKind === 'renamed'
            ? 'Rename'
            : 'Edit'
    return `${verb} ${nativeChatEditFileBaseName(file.path)}`
  }
  return `Edit ${files.length} files`
}

export function summarizeFileSubtitle(files: ToolFileDiff[]): string | null {
  if (files.length === 0) return null
  const added = files.reduce((sum, f) => sum + f.added, 0)
  const removed = files.reduce((sum, f) => sum + f.removed, 0)
  const counts = added > 0 || removed > 0 ? `+${added} -${removed}` : null
  if (files.length === 1) {
    return counts ? `${files[0].path} · ${counts}` : files[0].path
  }
  return counts ?? `${files.length} files`
}

export function extractMcpResultText(result: unknown): string | undefined {
  if (!isRecord(result)) return undefined
  if (Array.isArray(result.content)) {
    const parts = result.content
      .map((item) => {
        if (typeof item === 'string') return item
        if (isRecord(item)) {
          return readString(item.text) ?? JSON.stringify(item, null, 2)
        }
        return null
      })
      .filter((text): text is string => Boolean(text))
    if (parts.length > 0) return parts.join('\n')
  }
  if (result.structuredContent !== undefined && result.structuredContent !== null) {
    return JSON.stringify(result.structuredContent, null, 2)
  }
  return undefined
}

export function extractDynamicContentText(items: unknown): string | undefined {
  if (!Array.isArray(items)) return undefined
  const parts = items
    .map((item) => {
      if (!isRecord(item)) return null
      const text = readString(item.text)
      if (text) return text
      const type = readString(item.type)
      if (type === 'inputImage') return '[image]'
      if (type === 'inputAudio') return '[audio]'
      return null
    })
    .filter((text): text is string => Boolean(text))
  return parts.length > 0 ? parts.join('\n') : undefined
}

export function extractFunctionCallOutput(body: unknown): string | undefined {
  if (typeof body === 'string') return body.length > 0 ? body : undefined
  if (!Array.isArray(body)) return undefined
  const parts = body
    .map((item) => {
      if (typeof item === 'string') return item.length > 0 ? item : null
      if (!isRecord(item)) return null
      const type = readString(item.type)
      if (type === 'input_text' || type === 'inputText' || type === 'text') {
        return readString(item.text)
      }
      if (type === 'input_image' || type === 'inputImage') return '[image]'
      if (type === 'input_audio' || type === 'inputAudio') return '[audio]'
      if (type === 'encrypted_content') return '[encrypted content]'
      return readString(item.text)
    })
    .filter((text): text is string => Boolean(text))
  return parts.length > 0 ? parts.join('\n') : undefined
}

export function extractTodoItems(value: unknown): ToolTodoItem[] {
  if (!Array.isArray(value)) return []
  const items: ToolTodoItem[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const text = readString(entry.step) ?? readString(entry.content) ?? readString(entry.text)
    if (!text) continue
    items.push({
      text,
      status: normalizeTodoStatus(readString(entry.status))
    })
  }
  return items
}

function normalizeTodoStatus(status: string | null): ToolTodoStatus {
  if (status === 'completed' || status === 'done') return 'completed'
  if (status === 'inProgress' || status === 'in_progress') return 'in_progress'
  return 'pending'
}

export function parseCollabAgentStates(value: unknown): ToolAgentState[] {
  if (!isRecord(value)) return []
  const states: ToolAgentState[] = []
  for (const [id, rawState] of Object.entries(value)) {
    if (!isRecord(rawState)) continue
    const status = readString(rawState.status)
    if (!status) continue
    states.push({
      id,
      status,
      message: readString(rawState.message)
    })
  }
  return states
}

export function formatImageGenerationFailure(failure: unknown): string | null {
  if (!isRecord(failure)) return null
  const message = readString(failure.message)
  if (message) return message
  const type = readString(failure.type)
  if (type === 'usageLimitExceeded') {
    const limitId = readString(failure.limitId)
    const resetsAt = readNumber(failure.resetsAt)
    const parts = [limitId ? `Usage limit exceeded (${limitId})` : 'Usage limit exceeded']
    if (resetsAt !== undefined) {
      const ms = resetsAt > 1e12 ? resetsAt : resetsAt * 1000
      parts.push(`resets at ${new Date(ms).toISOString()}`)
    }
    return parts.join(' · ')
  }
  return type
}

export function formatWebUrlLabel(url: string): string {
  try {
    const parsed = new URL(url)
    const path = parsed.pathname === '/' ? '' : parsed.pathname
    return collapsedToolInputPrefix(`${parsed.host}${path}`)
  } catch {
    return collapsedToolInputPrefix(url)
  }
}

export function uniqueStrings(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values) {
    const trimmed = raw?.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function summarizeBaseNames(paths: string[]): string {
  const names = paths.map((p) => nativeChatEditFileBaseName(p))
  if (names.length <= 3) return names.join(', ')
  return `${names.slice(0, 3).join(', ')} +${names.length - 3}`
}

export function extractTextResult(item: JsonlRecord): string | undefined {
  const error = readString(readRecord(item.error).message)
  const text =
    readString(item.aggregatedOutput) ?? readString(item.output) ?? readString(item.text) ?? error
  if (text) return text
  if (item.result !== undefined && item.result !== null) {
    return typeof item.result === 'string' ? item.result : JSON.stringify(item.result, null, 2)
  }
  return undefined
}

export function boundOutput(value: string | undefined): string | undefined {
  if (!value) return value
  if (value.length <= MAX_TOOL_OUTPUT_CHARS) return value
  return `${value.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… truncated`
}

export function readDetailOutput(tool: ToolCallData | undefined): string | undefined {
  if (!tool) return undefined
  return 'output' in tool.detail && typeof tool.detail.output === 'string'
    ? tool.detail.output
    : undefined
}

export function readCommandText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    return value
      .filter((part): part is string => typeof part === 'string')
      .join(' ')
      .trim()
  }
  return ''
}
