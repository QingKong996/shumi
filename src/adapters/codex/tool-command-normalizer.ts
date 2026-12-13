import type { ToolCallData, ToolStatus } from '../../core/protocol'
import {
  collapsedToolInputPrefix,
  nativeChatEditFileBaseName,
  posixShellWords,
  powershellInvocationScript,
  unwrapLoginShellCommand
} from '../../core/vendor/orca-tools'
import type { JsonlRecord } from './jsonl-rpc'
import { isRecord, readString } from './protocol-helpers'
import {
  boundOutput,
  readCommandText,
  summarizeBaseNames,
  uniqueStrings
} from './tool-normalizer-helpers'

export function unwrapShellCommand(rawCommand: string): string {
  const trimmed = rawCommand.trim()
  if (!trimmed) return ''

  const posixUnwrapped = unwrapLoginShellCommand(trimmed)
  if (posixUnwrapped !== trimmed) {
    return posixUnwrapped.trim()
  }

  const words = splitShellArgs(trimmed)
  if (words && words.length >= 3) {
    const exe = nativeChatEditFileBaseName(words[0] ?? '').toLowerCase()
    if (exe === 'powershell' || exe === 'powershell.exe' || exe === 'pwsh' || exe === 'pwsh.exe') {
      const script = powershellInvocationScript(words.slice(1))
      if (script && script.trim()) {
        return script.trim()
      }
    }
    if ((exe === 'cmd' || exe === 'cmd.exe') && words.some((w) => w.toLowerCase() === '/c')) {
      const idx = words.findIndex((w) => w.toLowerCase() === '/c')
      const rest = words
        .slice(idx + 1)
        .join(' ')
        .trim()
      if (rest) return rest
    }
  }

  return trimmed
}

function splitShellArgs(command: string): string[] | null {
  const parsed = posixShellWords(command)
  if (parsed) return parsed
  const matches = command.match(/"[^"]*"|'[^']*'|\S+/g)
  if (!matches) return null
  return matches.map((token) => {
    if (
      (token.startsWith('"') && token.endsWith('"')) ||
      (token.startsWith("'") && token.endsWith("'"))
    ) {
      return token.slice(1, -1)
    }
    return token
  })
}

export function normalizeCommandExecution(
  id: string,
  item: JsonlRecord,
  status: ToolStatus,
  durationMs: number | null,
  exitCode: number | null,
  prevOutput: string | undefined
): ToolCallData {
  const rawCommand = readCommandText(item.command)
  const displayCommand = unwrapShellCommand(rawCommand)
  const cwd = readString(item.cwd)
  const output = boundOutput(
    readString(item.aggregatedOutput) ?? readString(item.output) ?? prevOutput
  )
  const actions = Array.isArray(item.commandActions) ? item.commandActions.filter(isRecord) : []

  const normalizedFromActions = normalizeCommandActions(
    id,
    actions,
    displayCommand,
    status,
    durationMs,
    output
  )
  if (normalizedFromActions) {
    return normalizedFromActions
  }

  const actionSummaries =
    actions.length > 1
      ? actions.map(formatCommandActionSummary).filter((label): label is string => Boolean(label))
      : []

  return {
    id,
    kind: 'command',
    title: displayCommand ? collapsedToolInputPrefix(displayCommand) : 'Run command',
    subtitle: exitCode !== null && exitCode !== 0 ? `exit ${exitCode}` : null,
    status,
    durationMs,
    detail: {
      kind: 'command',
      command: displayCommand,
      cwd,
      ...(actionSummaries.length > 0 ? { actions: actionSummaries } : {}),
      exitCode,
      ...(output ? { output } : {})
    }
  }
}

function normalizeCommandActions(
  id: string,
  actions: JsonlRecord[],
  displayCommand: string,
  status: ToolStatus,
  durationMs: number | null,
  output: string | undefined
): ToolCallData | null {
  if (actions.length === 0) return null

  const actionTypes = actions.map((action) => readString(action.type))
  if (actionTypes.every((t) => t === 'read')) {
    const paths = uniqueStrings(
      actions.map((action) => readString(action.path) ?? readString(action.name))
    )
    const primary = paths[0] ?? displayCommand
    if (paths.length <= 1) {
      return {
        id,
        kind: 'read',
        title: `Read ${nativeChatEditFileBaseName(primary)}`,
        subtitle: primary,
        status,
        durationMs,
        detail: { kind: 'read', path: primary, ...(output ? { output } : {}) }
      }
    }
    return {
      id,
      kind: 'read',
      title: `Read ${paths.length} files`,
      subtitle: summarizeBaseNames(paths),
      status,
      durationMs,
      detail: { kind: 'read', path: primary, paths, ...(output ? { output } : {}) }
    }
  }

  if (actionTypes.every((t) => t === 'search')) {
    const queries = uniqueStrings(actions.map((action) => readString(action.query)))
    const paths = uniqueStrings(actions.map((action) => readString(action.path)))
    const title =
      queries.length === 1
        ? `Search "${collapsedToolInputPrefix(queries[0])}"`
        : queries.length > 1
          ? `Search ${queries.length} queries`
          : 'Search files'
    const subtitle =
      paths.length === 1
        ? paths[0]
        : paths.length > 1
          ? `${paths.length} paths`
          : queries.length > 1
            ? collapsedToolInputPrefix(queries.join(', '))
            : null
    return {
      id,
      kind: 'search',
      title,
      subtitle,
      status,
      durationMs,
      detail: {
        kind: 'search',
        query: queries[0] ?? null,
        ...(queries.length > 1 ? { queries } : {}),
        path: paths[0] ?? null,
        ...(paths.length > 1 ? { paths } : {}),
        ...(output ? { output } : {})
      }
    }
  }

  if (actionTypes.every((t) => t === 'listFiles')) {
    const paths = uniqueStrings(actions.map((action) => readString(action.path)))
    const title =
      paths.length === 1
        ? `List ${nativeChatEditFileBaseName(paths[0])}`
        : paths.length > 1
          ? `List ${paths.length} directories`
          : 'List files'
    const subtitle =
      paths.length === 1 ? paths[0] : paths.length > 1 ? summarizeBaseNames(paths) : null
    return {
      id,
      kind: 'list',
      title,
      subtitle,
      status,
      durationMs,
      detail: {
        kind: 'list',
        path: paths[0] ?? null,
        ...(paths.length > 1 ? { paths } : {}),
        ...(output ? { output } : {})
      }
    }
  }

  return null
}

function formatCommandActionSummary(action: JsonlRecord): string | null {
  const type = readString(action.type)
  if (type === 'read') {
    const path = readString(action.path) ?? readString(action.name)
    return path ? `Read ${nativeChatEditFileBaseName(path)}` : 'Read file'
  }
  if (type === 'search') {
    const query = readString(action.query)
    const path = readString(action.path)
    if (query) return `Search "${collapsedToolInputPrefix(query)}"`
    return path ? `Search ${nativeChatEditFileBaseName(path)}` : 'Search files'
  }
  if (type === 'listFiles') {
    const path = readString(action.path)
    return path ? `List ${nativeChatEditFileBaseName(path)}` : 'List files'
  }
  return null
}
