import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import type { AgentSessionSummary } from '../../shared/agent/api'
import { expandHomePath, getPiAgentDir } from '../adapter/probe/environment'
import { getNonEmptyString, readJsonObject } from '../adapter/probe/files'
import type { JsonlRecord } from './jsonl-rpc'

const SESSION_PROGRESS_BATCH_SIZE = 20

type PiSessionFile = {
  path: string
  modifiedAt: number
}

export async function listPiSessions(
  cwd: string,
  onProgress?: (sessions: AgentSessionSummary[]) => void
): Promise<AgentSessionSummary[]> {
  const files = await collectSessionFiles(cwd)
  const summaries: AgentSessionSummary[] = []
  let emittedCount = 0

  for (const file of files) {
    const summary = await readPiSessionSummary(file.path, file.modifiedAt, cwd)

    if (summary) {
      summaries.push(summary)

      if (onProgress && summaries.length - emittedCount >= SESSION_PROGRESS_BATCH_SIZE) {
        emittedCount = summaries.length
        onProgress([...summaries])
      }
    }
  }

  if (onProgress && summaries.length > emittedCount) {
    onProgress([...summaries])
  }

  return summaries
}

async function collectSessionFiles(cwd: string): Promise<PiSessionFile[]> {
  const directories = getPiSessionDirectories(cwd)
  const paths = new Set<string>()

  for (const directory of directories) {
    const files = await collectJsonlFiles(directory)

    for (const file of files) {
      paths.add(file)
    }
  }

  const files = await Promise.all(
    [...paths].map(async (path): Promise<PiSessionFile | null> => {
      try {
        const details = await stat(path)
        return { path, modifiedAt: details.mtimeMs }
      } catch {
        return null
      }
    })
  )

  return files
    .filter((file): file is PiSessionFile => file !== null)
    .sort((left, right) => right.modifiedAt - left.modifiedAt)
}

function getPiSessionDirectories(cwd: string): string[] {
  const agentDir = getPiAgentDir()
  const resolvedCwd = resolve(cwd)
  const safePath = `--${resolvedCwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
  const directories = new Set([join(agentDir, 'sessions', safePath)])
  const settings = readJsonObject(join(agentDir, 'settings.json'))
  const configuredDirectories = [
    process.env.PI_CODING_AGENT_SESSION_DIR,
    getNonEmptyString(settings?.sessionDir)
  ]

  for (const configuredDirectory of configuredDirectories) {
    if (configuredDirectory) {
      const expanded = expandHomePath(configuredDirectory)
      directories.add(isAbsolute(expanded) ? expanded : resolve(expanded))
    }
  }

  return [...directories]
}

async function collectJsonlFiles(directory: string, depth = 0): Promise<string[]> {
  if (depth > 2) {
    return []
  }

  let entries

  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return []
  }

  const files: string[] = []

  for (const entry of entries) {
    const path = join(directory, entry.name)

    if (entry.isDirectory() || entry.isSymbolicLink()) {
      files.push(...(await collectJsonlFiles(path, depth + 1)))
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      files.push(path)
    }
  }

  return files
}

async function readPiSessionSummary(
  path: string,
  modifiedAt: number,
  expectedCwd: string
): Promise<AgentSessionSummary | null> {
  const stream = createReadStream(path, { encoding: 'utf8' })
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  let header: JsonlRecord | null = null
  let name: string | null = null
  let firstUserMessage = ''
  let messageCount = 0
  let model: string | null = null
  let effort: string | null = null

  try {
    for await (const line of lines) {
      if (line.trim().length === 0) {
        continue
      }

      let value: unknown

      try {
        value = JSON.parse(line)
      } catch {
        continue
      }

      const entry = readRecord(value)

      if (!header) {
        if (entry.type !== 'session') {
          return null
        }

        header = entry
        continue
      }

      if (entry.type === 'session_info') {
        name = readString(entry.name)
        continue
      }

      if (entry.type === 'model_change') {
        const provider = readString(entry.provider)
        const modelId = readString(entry.modelId)
        model = provider && modelId ? `${provider}/${modelId}` : (modelId ?? model)
        continue
      }

      if (entry.type === 'thinking_level_change') {
        effort = readString(entry.thinkingLevel) ?? effort
        continue
      }

      if (entry.type !== 'message') {
        continue
      }

      messageCount += 1
      const message = readRecord(entry.message)

      if (message.role === 'user' && !firstUserMessage) {
        firstUserMessage = textFromContent(message.content) ?? ''
      }

      if (message.role === 'assistant') {
        const provider = readString(message.provider)
        const modelId = readString(message.model)
        model = provider && modelId ? `${provider}/${modelId}` : (modelId ?? model)
        effort = readString(message.thinkingLevel) ?? effort
      }
    }
  } catch {
    return null
  } finally {
    lines.close()
    stream.destroy()
  }

  if (!header) {
    return null
  }

  const id = readString(header.id)
  const sessionCwd = readString(header.cwd)

  if (!id || (sessionCwd && !pathsEqual(sessionCwd, expectedCwd))) {
    return null
  }

  const createdAt = Date.parse(readString(header.timestamp) ?? '')
  const title = name ?? (firstUserMessage || id.slice(0, 8))

  return {
    id: path,
    harness: 'pi',
    cwd: sessionCwd ?? resolve(expectedCwd),
    title,
    preview: firstUserMessage,
    model,
    effort,
    createdAt: Number.isNaN(createdAt) ? modifiedAt : createdAt,
    updatedAt: modifiedAt,
    messageCount
  }
}

function textFromContent(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.length > 0 ? value : null
  }

  if (!Array.isArray(value)) {
    return null
  }

  const text = value
    .flatMap((blockValue) => {
      const block = readRecord(blockValue)
      return block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    })
    .join('\n')

  return text.length > 0 ? text : null
}

function pathsEqual(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }

  return normalize(left) === normalize(right)
}

function readRecord(value: unknown): JsonlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonlRecord)
    : {}
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}
