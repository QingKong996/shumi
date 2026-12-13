import type { ToolCallData, ToolStatus } from '../../core/protocol'
import {
  collapsedToolInputPrefix,
  mcpToolIdentity,
  nativeChatEditFileBaseName,
  toolExecutionMetadata,
  toolWebSearchResults
} from '../../core/vendor/orca-tools'
import type { JsonlRecord } from './jsonl-rpc'
import { isRecord, readRecord, readString } from './protocol-helpers'
import { normalizeCommandExecution, unwrapShellCommand } from './tool-command-normalizer'
import {
  boundOutput,
  extractDynamicContentText,
  extractFunctionCallOutput,
  extractMcpResultText,
  extractTextResult,
  extractTodoItems,
  formatImageGenerationFailure,
  formatWebUrlLabel,
  parseCollabAgentStates,
  parseFileChanges,
  readDetailOutput,
  summarizeFileChanges,
  summarizeFileSubtitle,
  uniqueStrings
} from './tool-normalizer-helpers'

export { unwrapShellCommand }

const IGNORED_ITEM_TYPES = new Set(['hookPrompt', 'sleep'])
const DIAGNOSTIC_ITEM_TYPES = new Set([
  'contextCompaction',
  'enteredReviewMode',
  'exitedReviewMode'
])
const TODO_TOOL_NAMES = new Set(['update_plan', 'todowrite', 'todo_write'])

export function classifyCodexNonMessageItem(
  item: JsonlRecord
): { kind: 'ignore' } | { kind: 'diagnostic'; message: string } | { kind: 'tool' } {
  const type = readString(item.type) ?? 'unknown'
  if (IGNORED_ITEM_TYPES.has(type)) {
    return { kind: 'ignore' }
  }
  if (DIAGNOSTIC_ITEM_TYPES.has(type)) {
    if (type === 'contextCompaction') {
      return { kind: 'diagnostic', message: 'Context compacted' }
    }
    const review = readString(item.review)
    const label = type === 'enteredReviewMode' ? 'Entered review mode' : 'Exited review mode'
    return { kind: 'diagnostic', message: review ? `${label}: ${review}` : label }
  }
  return { kind: 'tool' }
}

export function normalizeCodexTool(
  item: JsonlRecord,
  status: ToolStatus,
  previous?: ToolCallData
): ToolCallData {
  const id = readString(item.id) ?? previous?.id ?? 'tool'
  const type = readString(item.type) ?? 'tool'
  const meta = toolExecutionMetadata(item)
  const durationMs = meta.durationMs ?? previous?.durationMs ?? null
  const prevOutput = readDetailOutput(previous)

  if (type === 'commandExecution') {
    return normalizeCommandExecution(
      id,
      item,
      status,
      durationMs,
      meta.exitCode ?? null,
      prevOutput
    )
  }

  if (type === 'fileChange') {
    return normalizeFileChange(id, item, status, durationMs, previous, prevOutput)
  }

  if (type === 'mcpToolCall' || type === 'dynamicToolCall') {
    return normalizeMcpOrDynamicTool(id, item, status, durationMs, prevOutput)
  }

  if (type === 'webSearch') {
    return normalizeWebSearch(id, item, status, durationMs, prevOutput)
  }

  if (type === 'imageView') {
    const path = readString(item.path) ?? ''
    return {
      id,
      kind: 'read',
      title: path ? `View ${nativeChatEditFileBaseName(path)}` : 'View image',
      subtitle: path || null,
      status,
      durationMs,
      detail: { kind: 'read', path }
    }
  }

  if (type === 'imageGeneration') {
    return normalizeImageGeneration(id, item, status, durationMs)
  }

  if (type === 'collabAgentToolCall' || type === 'subAgentActivity') {
    return normalizeAgentTool(id, item, status, durationMs, prevOutput)
  }

  if (type === 'functionCallOutput') {
    return normalizeFunctionCallOutput(id, item, status, durationMs, prevOutput)
  }

  const name = readString(item.name) ?? type
  const todo = tryNormalizeTodoTool(id, name, item.arguments, status, durationMs)
  if (todo) return todo

  const output = boundOutput(extractTextResult(item) ?? prevOutput)
  return {
    id,
    kind: 'generic',
    title: name,
    status,
    durationMs,
    detail: {
      kind: 'generic',
      name,
      ...(item.arguments !== undefined ? { input: item.arguments } : {}),
      ...(output ? { output } : {})
    }
  }
}

export function normalizeCodexPlanUpdate(
  turnId: string,
  params: JsonlRecord,
  status: ToolStatus
): ToolCallData | null {
  const items = extractTodoItems(params.plan)
  if (items.length === 0) return null

  const explanation = readString(params.explanation)
  const completedCount = items.filter((item) => item.status === 'completed').length
  const effectiveStatus: ToolStatus = completedCount === items.length ? 'completed' : status

  return {
    id: `plan:${turnId}`,
    kind: 'todo',
    title: `Plan (${completedCount}/${items.length})`,
    subtitle: explanation ? collapsedToolInputPrefix(explanation) : null,
    status: effectiveStatus,
    durationMs: null,
    detail: {
      kind: 'todo',
      explanation,
      items
    }
  }
}

export function appendCodexToolOutput(tool: ToolCallData, delta: string): ToolCallData {
  if (tool.detail.kind === 'todo') {
    return tool
  }
  const prev = readDetailOutput(tool) ?? ''
  const nextOutput = boundOutput(prev + delta) ?? ''
  return {
    ...tool,
    detail: {
      ...tool.detail,
      output: nextOutput
    }
  }
}

export function applyCodexFileChangePatch(
  id: string,
  changes: unknown,
  previous?: ToolCallData
): ToolCallData {
  const files = parseFileChanges(changes)
  const prevOutput = readDetailOutput(previous)
  return {
    id,
    kind: 'file_change',
    title: summarizeFileChanges(files),
    subtitle: summarizeFileSubtitle(files),
    status: previous?.status ?? 'running',
    durationMs: previous?.durationMs ?? null,
    detail: {
      kind: 'file_change',
      files,
      ...(prevOutput ? { output: prevOutput } : {})
    }
  }
}

export function codexItemToolStatus(item: JsonlRecord, isHistory = false): ToolStatus {
  const status = readString(item.status)
  if (
    isHistory &&
    (status === 'inProgress' ||
      status === 'in_progress' ||
      status === 'pending' ||
      status === 'generating')
  ) {
    return 'running'
  }
  if (status === 'failed' || status === 'declined' || isRecord(item.failure)) return 'failed'
  if (
    status === 'interrupted' ||
    status === 'cancelled' ||
    (readString(item.type) === 'subAgentActivity' && readString(item.kind) === 'interrupted')
  ) {
    return 'cancelled'
  }
  return 'completed'
}

function normalizeWebSearch(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null,
  prevOutput: string | undefined
): ToolCallData {
  const actionRecord = readRecord(item.action)
  const actionType = readString(actionRecord.type)
  const results = toolWebSearchResults(item.results ?? actionRecord.results)
  const output = boundOutput(extractTextResult(item) ?? prevOutput)

  if (actionType === 'openPage') {
    const url = readString(actionRecord.url)
    return {
      id,
      kind: 'web_search',
      title: url ? `Open ${formatWebUrlLabel(url)}` : 'Open web page',
      subtitle: url,
      status,
      durationMs,
      detail: {
        kind: 'web_search',
        action: 'open_page',
        url,
        ...(results.length > 0 ? { results } : {}),
        ...(output ? { output } : {})
      }
    }
  }

  if (actionType === 'findInPage') {
    const url = readString(actionRecord.url)
    const pattern = readString(actionRecord.pattern)
    return {
      id,
      kind: 'web_search',
      title: pattern ? `Find "${collapsedToolInputPrefix(pattern)}"` : 'Find in page',
      subtitle: url,
      status,
      durationMs,
      detail: {
        kind: 'web_search',
        action: 'find_in_page',
        url,
        pattern,
        ...(results.length > 0 ? { results } : {}),
        ...(output ? { output } : {})
      }
    }
  }

  const queries = uniqueStrings(
    Array.isArray(actionRecord.queries) ? actionRecord.queries.map((q) => readString(q)) : []
  )
  const query = readString(item.query) ?? readString(actionRecord.query) ?? queries[0] ?? null
  const allQueries =
    query && queries.length > 0 && !queries.includes(query) ? [query, ...queries] : queries

  return {
    id,
    kind: 'web_search',
    title: query
      ? `Search "${collapsedToolInputPrefix(query)}"`
      : allQueries.length > 0
        ? `Search ${allQueries.length} queries`
        : 'Web search',
    subtitle: allQueries.length > 1 ? `${allQueries.length} queries` : null,
    status,
    durationMs,
    detail: {
      kind: 'web_search',
      action: 'search',
      query,
      ...(allQueries.length > 0 ? { queries: allQueries } : {}),
      ...(results.length > 0 ? { results } : {}),
      ...(output ? { output } : {})
    }
  }
}

function normalizeImageGeneration(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null
): ToolCallData {
  const prompt = readString(item.revisedPrompt)
  const savedPath = readString(item.savedPath)
  const statusText = readString(item.status)
  const error = formatImageGenerationFailure(item.failure)
  const effectiveStatus: ToolStatus = error || statusText === 'failed' ? 'failed' : status

  const title = savedPath
    ? `Generate ${nativeChatEditFileBaseName(savedPath)}`
    : prompt
      ? `Generate "${collapsedToolInputPrefix(prompt)}"`
      : 'Generate image'

  return {
    id,
    kind: 'image_gen',
    title,
    subtitle: savedPath ?? statusText,
    status: effectiveStatus,
    durationMs,
    detail: {
      kind: 'image_gen',
      prompt,
      savedPath,
      statusText,
      ...(error ? { error } : {})
    }
  }
}

function normalizeAgentTool(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null,
  prevOutput: string | undefined
): ToolCallData {
  const action = readString(item.tool) ?? readString(item.kind) ?? 'agent'
  const prompt = readString(item.prompt)
  const model = readString(item.model)
  const reasoningEffort = readString(item.reasoningEffort)
  const agentPath = readString(item.agentPath)
  const agentThreadId = readString(item.agentThreadId)
  const receiverIds = uniqueStrings(
    Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.map((v) => readString(v)) : []
  )
  const agents = parseCollabAgentStates(item.agentsStates)
  const output = boundOutput(extractTextResult(item) ?? prevOutput)

  const targetCount = agents.length || receiverIds.length
  const title = prompt
    ? `${action}: ${collapsedToolInputPrefix(prompt)}`
    : agentPath
      ? `${action}: ${agentPath}`
      : targetCount > 0
        ? `${action} (${targetCount} agent${targetCount > 1 ? 's' : ''})`
        : action

  const modelLabel = [model, reasoningEffort]
    .filter((part): part is string => Boolean(part))
    .join(' · ')
  const subtitle = modelLabel || (prompt && agentPath ? agentPath : null)

  return {
    id,
    kind: 'agent',
    title,
    subtitle,
    status,
    durationMs,
    detail: {
      kind: 'agent',
      action,
      prompt,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(agentPath ? { agentPath } : {}),
      ...(agentThreadId ? { agentThreadId } : {}),
      ...(receiverIds.length > 0 ? { receiverIds } : {}),
      ...(agents.length > 0 ? { agents } : {}),
      ...(output ? { output } : {})
    }
  }
}

function normalizeFunctionCallOutput(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null,
  prevOutput: string | undefined
): ToolCallData {
  const namespace = readString(item.namespace)
  const rawName = readString(item.name) ?? 'function'
  const title = namespace ? `${namespace}/${rawName}` : rawName
  const output = boundOutput(extractFunctionCallOutput(item.output) ?? prevOutput)

  return {
    id,
    kind: 'generic',
    title,
    subtitle: namespace,
    status,
    durationMs,
    detail: {
      kind: 'generic',
      name: title,
      ...(output ? { output } : {})
    }
  }
}

function tryNormalizeTodoTool(
  id: string,
  toolName: string,
  args: unknown,
  status: ToolStatus,
  durationMs: number | null
): ToolCallData | null {
  const normalizedName = toolName.trim().toLowerCase()
  if (!TODO_TOOL_NAMES.has(normalizedName)) return null
  if (!isRecord(args)) return null

  const items = extractTodoItems(args.plan ?? args.todos)
  if (items.length === 0) return null

  const explanation = readString(args.explanation)
  const completedCount = items.filter((item) => item.status === 'completed').length
  return {
    id,
    kind: 'todo',
    title: `Plan (${completedCount}/${items.length})`,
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

function normalizeFileChange(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null,
  previous: ToolCallData | undefined,
  prevOutput: string | undefined
): ToolCallData {
  const parsedFiles = parseFileChanges(item.changes)
  const files =
    parsedFiles.length > 0
      ? parsedFiles
      : previous?.detail.kind === 'file_change'
        ? previous.detail.files
        : []
  const output = boundOutput(readString(item.output) ?? prevOutput)

  return {
    id,
    kind: 'file_change',
    title: summarizeFileChanges(files),
    subtitle: summarizeFileSubtitle(files),
    status,
    durationMs,
    detail: {
      kind: 'file_change',
      files,
      ...(output ? { output } : {})
    }
  }
}

function normalizeMcpOrDynamicTool(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null,
  prevOutput: string | undefined
): ToolCallData {
  const rawServer = readString(item.server) ?? readString(item.namespace)
  const rawTool = readString(item.tool) ?? 'tool'
  const todo = tryNormalizeTodoTool(id, rawTool, item.arguments, status, durationMs)
  if (todo) return todo

  const identity = mcpToolIdentity(
    rawTool,
    rawServer ? { server: rawServer, tool: rawTool } : undefined
  )
  const error = readString(readRecord(item.error).message)
  const output = boundOutput(
    extractMcpResultText(item.result) ?? extractDynamicContentText(item.contentItems) ?? prevOutput
  )

  return {
    id,
    kind: 'mcp',
    title: rawServer
      ? `${rawServer}/${rawTool}`
      : identity
        ? `${identity.server}/${identity.tool}`
        : rawTool,
    subtitle: identity?.server ?? rawServer,
    status,
    durationMs,
    detail: {
      kind: 'mcp',
      server: rawServer,
      tool: rawTool,
      ...(item.arguments !== undefined ? { arguments: item.arguments } : {}),
      ...(output ? { output } : {}),
      ...(error ? { error } : {})
    }
  }
}
