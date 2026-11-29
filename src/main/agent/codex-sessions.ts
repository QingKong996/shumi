import type { AgentSessionSummary } from '../../shared/agent/api'
import { HARNESS_DEFINITIONS } from '../adapter/probe/definitions'
import { findCommandResolution } from '../adapter/probe/resolution'
import { CODEX_CODEC, initializeCodexAppServer } from './adapters/codex'
import { JsonlRpcRequester, spawnJsonlRpcProcess, type JsonlRecord } from './jsonl-rpc'

const SESSION_PAGE_LIMIT = 100
const MAX_SESSION_PAGES = 50

export async function listCodexSessions(
  cwd: string,
  onProgress?: (sessions: AgentSessionSummary[]) => void
): Promise<AgentSessionSummary[]> {
  const definition = HARNESS_DEFINITIONS.find((entry) => entry.id === 'codex')

  if (!definition) {
    return []
  }

  const resolution = await findCommandResolution(
    definition,
    process.env.Path ?? process.env.PATH ?? ''
  )

  if (!resolution) {
    return []
  }

  const transport = spawnJsonlRpcProcess({
    executable: resolution.executable,
    args: ['app-server'],
    cwd,
    env: { ...process.env }
  })

  try {
    const requester = new JsonlRpcRequester(transport, CODEX_CODEC)
    await initializeCodexAppServer(requester, transport)

    const summaries: AgentSessionSummary[] = []
    const seen = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | null = null

    for (let page = 0; page < MAX_SESSION_PAGES; page += 1) {
      const result = await requester.request(
        'thread/list',
        {
          cwd,
          limit: SESSION_PAGE_LIMIT,
          sortKey: 'updated_at',
          sortDirection: 'desc',
          archived: false,
          ...(cursor ? { cursor } : {})
        },
        { timeoutMs: 30_000 }
      )

      const pageSummaries = codexSessionSummaries(result, cwd, seen)

      if (pageSummaries.length > 0) {
        summaries.push(...pageSummaries)
        onProgress?.([...summaries].sort((left, right) => right.updatedAt - left.updatedAt))
      }

      const nextCursor = readString(readRecord(result).nextCursor)

      if (!nextCursor || seenCursors.has(nextCursor)) {
        break
      }

      seenCursors.add(nextCursor)
      cursor = nextCursor
    }

    return summaries.sort((left, right) => right.updatedAt - left.updatedAt)
  } finally {
    await transport.close().catch(() => undefined)
  }
}

function codexSessionSummaries(
  value: unknown,
  cwd: string,
  seen: Set<string>
): AgentSessionSummary[] {
  const data = readRecord(value).data

  if (!Array.isArray(data)) {
    return []
  }

  const summaries: AgentSessionSummary[] = []

  for (const threadValue of data) {
    const thread = readRecord(threadValue)
    const id = readString(thread.id)

    if (
      !id ||
      seen.has(id) ||
      thread.ephemeral === true ||
      readString(thread.parentThreadId) ||
      readString(thread.attachedToThreadId)
    ) {
      continue
    }

    seen.add(id)
    const preview = readString(thread.preview) ?? ''
    const title = readString(thread.name) ?? (preview || id)

    summaries.push({
      id,
      harness: 'codex',
      cwd: readString(thread.cwd) ?? cwd,
      title,
      preview,
      model: readString(thread.model),
      effort: readString(thread.reasoningEffort),
      createdAt: secondsToMilliseconds(readNumber(thread.createdAt)) ?? 0,
      updatedAt:
        secondsToMilliseconds(readNumber(thread.recencyAt)) ??
        secondsToMilliseconds(readNumber(thread.updatedAt)) ??
        0
    })
  }

  return summaries
}

function secondsToMilliseconds(value: number | undefined): number | undefined {
  return value === undefined ? undefined : value * 1000
}

function readRecord(value: unknown): JsonlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonlRecord)
    : {}
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
