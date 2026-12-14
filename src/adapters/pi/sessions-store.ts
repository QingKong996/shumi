import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import type { ListHarnessSessionsQuery, SessionSummary } from '../../core'
import {
  extractPiContentText,
  formatPiModelId,
  isRecord,
  readNumber,
  readRecord,
  readString
} from './protocol-helpers'

export type PiSessionsStoreOptions = {
  sessionsRoot?: string
  caseInsensitivePaths?: boolean
}

function expandTilde(inputPath: string): string {
  if (inputPath === '~') return homedir()
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return join(homedir(), inputPath.slice(2))
  }
  return inputPath
}

export function resolvePiSessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
  const explicitSessionDir = env.PI_CODING_AGENT_SESSION_DIR?.trim()
  if (explicitSessionDir) {
    return resolve(expandTilde(explicitSessionDir))
  }
  const agentDir = env.PI_CODING_AGENT_DIR?.trim()
  const baseAgentDir = agentDir ? resolve(expandTilde(agentDir)) : join(homedir(), '.pi', 'agent')
  return join(baseAgentDir, 'sessions')
}

export function encodePiSessionDirName(cwd: string): string {
  const resolved = resolve(cwd)
  return `--${resolved.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
}

function normalizePathKey(value: string, caseInsensitive: boolean): string {
  const normalized = resolve(value).replace(/[\\/]+$/, '')
  return caseInsensitive ? normalized.toLowerCase() : normalized
}

function parseTimestampMs(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function cleanPreview(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim()
  return compact.length > 140 ? `${compact.slice(0, 139).trimEnd()}…` : compact
}

type ParsedPiSessionFile = {
  filePath: string
  summary: SessionSummary
}

async function parsePiSessionFile(filePath: string): Promise<ParsedPiSessionFile | null> {
  let content: string
  let fileMtimeMs = 0
  try {
    const [raw, info] = await Promise.all([readFile(filePath, 'utf8'), stat(filePath)])
    content = raw
    fileMtimeMs = Math.trunc(info.mtimeMs)
  } catch {
    return null
  }

  const lines = content.split('\n')
  let sessionId: string | null = null
  let cwd = ''
  let createdAt = 0
  let latestEntryTime = 0
  let displayName: string | null = null
  let firstUserText = ''
  let latestModel: string | null = null
  let latestEffort: string | null = null
  let hasMessages = false

  for (const rawLine of lines) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.trim()) continue

    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(entry)) continue

    const entryType = readString(entry.type)
    const entryTime = parseTimestampMs(entry.timestamp)
    if (entryTime > latestEntryTime) {
      latestEntryTime = entryTime
    }

    if (entryType === 'session') {
      sessionId = readString(entry.id)
      cwd = readString(entry.cwd) ?? ''
      createdAt = entryTime || fileMtimeMs
      continue
    }

    if (!sessionId) continue

    if (entryType === 'session_info') {
      displayName = typeof entry.name === 'string' ? entry.name.trim() || null : null
      continue
    }

    if (entryType === 'model_change') {
      const nextModel = formatPiModelId(readString(entry.provider), readString(entry.modelId))
      if (nextModel) latestModel = nextModel
      continue
    }

    if (entryType === 'thinking_level_change') {
      const level = readString(entry.thinkingLevel)
      if (level) latestEffort = level
      continue
    }

    if (entryType === 'message') {
      const message = readRecord(entry.message)
      const role = readString(message.role)
      const msgTime = readNumber(message.timestamp)
      if (msgTime && msgTime > latestEntryTime) {
        latestEntryTime = msgTime
      }
      if (role === 'user') {
        hasMessages = true
        if (!firstUserText) {
          firstUserText = cleanPreview(extractPiContentText(message.content))
        }
      } else if (role === 'assistant') {
        hasMessages = true
        const msgModel = formatPiModelId(readString(message.provider), readString(message.model))
        if (msgModel) latestModel = msgModel
        const msgThinking = readString(message.thinkingLevel)
        if (msgThinking) latestEffort = msgThinking
      }
    }
  }

  if (!sessionId) return null
  if (!hasMessages && !displayName) return null

  const title = displayName || firstUserText || sessionId
  return {
    filePath,
    summary: {
      id: sessionId,
      harness: 'pi',
      nativeSessionId: sessionId,
      cwd,
      title,
      preview: firstUserText,
      model: latestModel,
      effort: latestEffort,
      createdAt: createdAt || fileMtimeMs,
      updatedAt: latestEntryTime || fileMtimeMs,
      active: false
    }
  }
}

async function collectSessionJsonlFiles(sessionsRoot: string): Promise<string[]> {
  if (!existsSync(sessionsRoot)) return []

  const files: string[] = []
  let topEntries
  try {
    topEntries = await readdir(sessionsRoot, { withFileTypes: true })
  } catch {
    return []
  }

  for (const entry of topEntries) {
    const fullPath = join(sessionsRoot, entry.name)
    if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      files.push(fullPath)
      continue
    }
    if (!entry.isDirectory()) continue

    let childEntries
    try {
      childEntries = await readdir(fullPath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const child of childEntries) {
      if (child.isFile() && child.name.endsWith('.jsonl')) {
        files.push(join(fullPath, child.name))
      }
    }
  }

  return files
}

async function scanPiSessions(
  query: ListHarnessSessionsQuery = {},
  options: PiSessionsStoreOptions = {}
): Promise<ParsedPiSessionFile[]> {
  const root = options.sessionsRoot ?? resolvePiSessionsRoot()
  const caseInsensitive = options.caseInsensitivePaths ?? process.platform === 'win32'
  const filterCwdKey = query.cwd ? normalizePathKey(query.cwd, caseInsensitive) : null

  const files = await collectSessionJsonlFiles(root)
  const parsed = await Promise.all(files.map((filePath) => parsePiSessionFile(filePath)))
  const results: ParsedPiSessionFile[] = []
  const seenIds = new Set<string>()

  const valid = parsed
    .filter((item): item is ParsedPiSessionFile => item !== null)
    .sort((left, right) => right.summary.updatedAt - left.summary.updatedAt)

  for (const item of valid) {
    if (seenIds.has(item.summary.nativeSessionId)) continue
    if (filterCwdKey) {
      if (!item.summary.cwd) continue
      const itemCwdKey = normalizePathKey(item.summary.cwd, caseInsensitive)
      if (itemCwdKey !== filterCwdKey) continue
    }
    seenIds.add(item.summary.nativeSessionId)
    results.push(item)
  }

  return results
}

export async function listPiSessions(
  query: ListHarnessSessionsQuery = {},
  options: PiSessionsStoreOptions = {}
): Promise<SessionSummary[]> {
  const items = await scanPiSessions(query, options)
  return items.map((item) => item.summary)
}

export async function findPiSessionFileById(
  sessionId: string,
  cwd?: string,
  options: PiSessionsStoreOptions = {}
): Promise<string | null> {
  if (existsSync(sessionId) && sessionId.endsWith('.jsonl')) {
    return resolve(sessionId)
  }

  const scoped = cwd ? await scanPiSessions({ cwd }, options) : []
  const direct = scoped.find((item) => item.summary.nativeSessionId === sessionId)
  if (direct) return direct.filePath

  const all = await scanPiSessions({}, options)
  return all.find((item) => item.summary.nativeSessionId === sessionId)?.filePath ?? null
}
