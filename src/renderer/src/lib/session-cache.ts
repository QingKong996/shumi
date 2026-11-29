import type { AgentSessionSummary } from '../../../shared/agent/api'
import type { ChatEntry, ChatMessageEntry, ChatToolEntry } from '@/hooks/use-agent-chat'

const CHAT_CACHE_STORAGE_KEY = 'shumi:chat-cache:v1'
const SESSION_LIST_CACHE_STORAGE_KEY = 'shumi:session-list-cache:v1'
const MAX_CACHED_ENTRIES_PER_WORKER = 200
const MAX_CACHED_SESSION_LIST_CWDS = 12

export type ChatCache = Record<string, ChatEntry[]>
type SessionListCache = Record<string, AgentSessionSummary[]>

export function loadChatCache(): ChatCache {
  try {
    const raw = window.localStorage.getItem(CHAT_CACHE_STORAGE_KEY)

    if (!raw) {
      return {}
    }

    const parsed: unknown = JSON.parse(raw)

    if (!isRecord(parsed)) {
      return {}
    }

    const cache: ChatCache = {}

    for (const [workerId, value] of Object.entries(parsed)) {
      if (!workerId || !Array.isArray(value)) {
        continue
      }

      const entries = value.flatMap(parseCachedEntry)

      if (entries.length > 0) {
        cache[workerId] = entries
      }
    }

    return cache
  } catch {
    return {}
  }
}

export function saveChatCache(cache: ChatCache): void {
  const sanitized: ChatCache = {}

  for (const [workerId, entries] of Object.entries(cache)) {
    const cachedEntries = entries
      .filter((entry): entry is ChatMessageEntry | ChatToolEntry => entry.kind !== 'notice')
      .slice(-MAX_CACHED_ENTRIES_PER_WORKER)
      .map((entry) =>
        entry.kind === 'message' && entry.streaming ? { ...entry, streaming: false } : entry
      )

    if (cachedEntries.length > 0) {
      sanitized[workerId] = cachedEntries
    }
  }

  try {
    window.localStorage.setItem(CHAT_CACHE_STORAGE_KEY, JSON.stringify(sanitized))
  } catch {
    // Ignore quota or storage write errors.
  }
}

export function loadCachedSessionList(cwd: string): AgentSessionSummary[] | null {
  const cache = loadSessionListCache()
  return cache[cwd] ?? null
}

export function saveCachedSessionList(cwd: string, sessions: AgentSessionSummary[]): void {
  const cache = loadSessionListCache()
  delete cache[cwd]
  cache[cwd] = sessions

  const keys = Object.keys(cache)

  if (keys.length > MAX_CACHED_SESSION_LIST_CWDS) {
    for (const staleKey of keys.slice(0, keys.length - MAX_CACHED_SESSION_LIST_CWDS)) {
      delete cache[staleKey]
    }
  }

  try {
    window.localStorage.setItem(SESSION_LIST_CACHE_STORAGE_KEY, JSON.stringify(cache))
  } catch {
    // Ignore quota or storage write errors.
  }
}

function loadSessionListCache(): SessionListCache {
  try {
    const raw = window.localStorage.getItem(SESSION_LIST_CACHE_STORAGE_KEY)

    if (!raw) {
      return {}
    }

    const parsed: unknown = JSON.parse(raw)

    if (!isRecord(parsed)) {
      return {}
    }

    const cache: SessionListCache = {}

    for (const [cwd, value] of Object.entries(parsed)) {
      if (!cwd || !Array.isArray(value)) {
        continue
      }

      cache[cwd] = value.flatMap(parseSessionSummary)
    }

    return cache
  } catch {
    return {}
  }
}

function parseCachedEntry(value: unknown): ChatEntry[] {
  if (!isRecord(value)) {
    return []
  }

  const id = readString(value.id)

  if (!id) {
    return []
  }

  if (value.kind === 'message') {
    const role = value.role

    if (role !== 'user' && role !== 'assistant' && role !== 'system') {
      return []
    }

    return [
      {
        kind: 'message',
        id,
        role,
        text: typeof value.text === 'string' ? value.text : '',
        reasoning: typeof value.reasoning === 'string' ? value.reasoning : '',
        streaming: false
      }
    ]
  }

  if (value.kind === 'tool') {
    const name = readString(value.name)
    const status = value.status

    if (
      !name ||
      (status !== 'running' &&
        status !== 'completed' &&
        status !== 'failed' &&
        status !== 'cancelled')
    ) {
      return []
    }

    return [
      {
        kind: 'tool',
        id,
        name,
        input: 'input' in value ? value.input : null,
        output: typeof value.output === 'string' ? value.output : '',
        status: status === 'running' ? 'completed' : status
      }
    ]
  }

  return []
}

function parseSessionSummary(value: unknown): AgentSessionSummary[] {
  if (!isRecord(value)) {
    return []
  }

  const id = readString(value.id)
  const harness = value.harness
  const cwd = readString(value.cwd)
  const title = readString(value.title)

  if (!id || (harness !== 'pi' && harness !== 'codex') || !cwd || !title) {
    return []
  }

  return [
    {
      id,
      harness,
      cwd,
      title,
      preview: typeof value.preview === 'string' ? value.preview : '',
      model: readString(value.model),
      effort: readString(value.effort),
      createdAt: readNumber(value.createdAt),
      updatedAt: readNumber(value.updatedAt),
      ...(typeof value.messageCount === 'number' && Number.isFinite(value.messageCount)
        ? { messageCount: value.messageCount }
        : {})
    }
  ]
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
