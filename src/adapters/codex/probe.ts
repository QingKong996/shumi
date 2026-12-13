import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

import {
  noopLogger,
  type CoreLogger,
  type HarnessInspectParams,
  type HarnessModelOption,
  type HarnessSnapshot,
  type ListHarnessSessionsQuery,
  type SessionSummary
} from '../../core'
import { JsonlRpcRequester, spawnJsonlRpcProcess } from './jsonl-rpc'
import {
  buildCodexSessionSettings,
  buildCodexSettingFields,
  CODEX_CODEC,
  initializeCodexAppServer,
  isRecord,
  parseApprovalPolicy,
  parseSandboxValue,
  readNumber,
  readRecord,
  readString
} from './protocol-helpers'

const COMMAND_TIMEOUT_MS = 8_000
const SESSION_PAGE_LIMIT = 100
const MAX_SESSION_PAGES = 50
const APP_MODEL_PACKAGES_KEY =
  'HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'

let cachedExecutable: string | null = null
const inspectCache = new Map<string, HarnessSnapshot>()

function runExecFile(
  file: string,
  args: string[],
  timeout = COMMAND_TIMEOUT_MS
): Promise<{ stdout: string; stderr: string; ok: boolean }> {
  return new Promise((resolveResult) => {
    execFile(file, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
      resolveResult({
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        ok: error === null
      })
    })
  })
}

function isRunnableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    if (process.platform === 'win32') return true
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function uniquePaths(values: string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const trimmed = value.trim()
    if (!trimmed) continue
    const key = process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

function expandWindowsEnv(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, name: string) => {
    const key = Object.keys(process.env).find((k) => k.toLowerCase() === name.toLowerCase())
    return key ? (process.env[key] ?? match) : match
  })
}

async function readWindowsRegistryPath(regKey: string): Promise<string | null> {
  const regExe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const result = await runExecFile(regExe, ['query', regKey, '/v', 'Path'])
  const match = `${result.stdout}\n${result.stderr}`.match(
    /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im
  )
  return match?.[1] ? expandWindowsEnv(match[1]) : null
}

async function findWindowsCodexAppPackage(): Promise<string | null> {
  if (process.platform !== 'win32') return null

  const regExe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const query = await runExecFile(regExe, [
    'query',
    APP_MODEL_PACKAGES_KEY,
    '/f',
    'OpenAI.Codex_*',
    '/k',
    '/s'
  ])
  const prefix = `${APP_MODEL_PACKAGES_KEY}\\OpenAI.Codex_`
  const keys = uniquePaths(
    `${query.stdout}\n${query.stderr}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith(prefix))
  ).sort((left, right) => right.localeCompare(left))

  for (const key of keys) {
    const rootQuery = await runExecFile(regExe, ['query', key, '/v', 'PackageRootFolder'])
    const root = `${rootQuery.stdout}\n${rootQuery.stderr}`.match(
      /^\s*PackageRootFolder\s+REG_SZ\s+(.+?)\s*$/im
    )?.[1]
    if (!root) continue
    const candidate = join(root, 'app', 'resources', 'codex.exe')
    if (isRunnableFile(candidate)) {
      return candidate
    }
  }
  return null
}

async function searchPathForCodex(): Promise<string | null> {
  const rawPaths: string[] = [process.env.Path ?? process.env.PATH ?? '']

  if (process.platform === 'win32') {
    const [machinePath, userPath] = await Promise.all([
      readWindowsRegistryPath(
        'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
      ),
      readWindowsRegistryPath('HKCU\\Environment')
    ])
    if (machinePath) rawPaths.push(machinePath)
    if (userPath) rawPaths.push(userPath)
  }

  const dirs = uniquePaths(rawPaths.flatMap((entry) => entry.split(delimiter)))
  const names =
    process.platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex.bat', 'codex'] : ['codex']

  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (isRunnableFile(candidate)) {
        return candidate
      }
    }
  }
  return null
}

export async function resolveCodexExecutable(refresh = false): Promise<string | null> {
  if (!refresh && cachedExecutable && isRunnableFile(cachedExecutable)) {
    return cachedExecutable
  }

  const configured = process.env.SHUMI_CODEX_PATH ?? process.env.CODEX_BIN
  if (configured && isRunnableFile(configured)) {
    cachedExecutable = configured
    return configured
  }

  const fromPath = await searchPathForCodex()
  if (fromPath) {
    cachedExecutable = fromPath
    return fromPath
  }

  const fromStoreApp = await findWindowsCodexAppPackage()
  if (fromStoreApp) {
    cachedExecutable = fromStoreApp
    return fromStoreApp
  }

  cachedExecutable = null
  return null
}

async function detectCodexVersion(executable: string): Promise<string | null> {
  const isBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable)
  const result = isBatch
    ? await runExecFile(process.env.ComSpec ?? 'cmd.exe', [
        '/d',
        '/s',
        '/c',
        `"${executable}" --version`
      ])
    : await runExecFile(executable, ['--version'])
  const text = `${result.stdout}\n${result.stderr}`.trim()
  const match = text.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/)
  return match?.[1] ?? (text.split(/\r?\n/)[0] || null)
}

async function syncModels(requester: JsonlRpcRequester): Promise<HarnessModelOption[]> {
  const models: HarnessModelOption[] = []
  const seenCursors = new Set<string>()
  let cursor: string | null = null

  for (let page = 0; page < 10; page += 1) {
    const response = await requester.request('model/list', cursor ? { cursor } : {}, {
      timeoutMs: 15_000
    })
    const data = readRecord(response).data
    if (!Array.isArray(data)) break

    for (const item of data) {
      if (!isRecord(item) || item.hidden === true) continue
      const id = readString(item.model) ?? readString(item.id)
      if (!id) continue
      const efforts = Array.isArray(item.supportedReasoningEfforts)
        ? item.supportedReasoningEfforts
            .map((entry) => (isRecord(entry) ? readString(entry.reasoningEffort) : null))
            .filter((entry): entry is string => entry !== null)
        : []
      models.push({
        id,
        name: readString(item.displayName) ?? id,
        description: readString(item.description) ?? undefined,
        reasoningEfforts: [...new Set(efforts)],
        defaultReasoningEffort: readString(item.defaultReasoningEffort),
        isDefault: item.isDefault === true
      })
    }

    const nextCursor = readString(readRecord(response).nextCursor)
    if (!nextCursor || seenCursors.has(nextCursor)) break
    seenCursors.add(nextCursor)
    cursor = nextCursor
  }

  return models
}

export async function inspectCodex(
  params: HarnessInspectParams = {},
  logger: CoreLogger = noopLogger
): Promise<HarnessSnapshot> {
  const cacheKey = params.cwd?.trim() || ''
  if (!params.refresh) {
    const cached = inspectCache.get(cacheKey)
    if (cached) return cached
  }

  const executable = await resolveCodexExecutable(params.refresh === true)
  if (!executable) {
    const unavailable: HarnessSnapshot = {
      id: 'codex',
      name: 'Codex',
      available: false,
      executable: null,
      version: null,
      cwd: cacheKey || null,
      models: [],
      currentSettings: buildCodexSessionSettings({
        model: null,
        effort: null,
        approvalPolicy: null,
        sandbox: null
      }),
      settingFields: [],
      error: 'Codex CLI was not found on this machine'
    }
    inspectCache.set(cacheKey, unavailable)
    return unavailable
  }

  const versionPromise = detectCodexVersion(executable)
  const transport = spawnJsonlRpcProcess({
    executable,
    args: ['app-server'],
    cwd: cacheKey || process.cwd(),
    env: { ...process.env }
  })

  try {
    const requester = new JsonlRpcRequester(transport, CODEX_CODEC, 15_000)
    await initializeCodexAppServer(requester, transport)

    const [version, models, configResult, reqResult] = await Promise.all([
      versionPromise,
      syncModels(requester).catch((err) => {
        logger.warn({ err }, 'Codex model/list failed')
        return [] as HarnessModelOption[]
      }),
      requester
        .request('config/read', cacheKey ? { cwd: cacheKey } : {}, { timeoutMs: 12_000 })
        .catch((err) => {
          logger.warn({ err }, 'Codex config/read failed')
          return null
        }),
      requester
        .request('configRequirements/read', undefined, { timeoutMs: 12_000 })
        .catch((err) => {
          logger.debug({ err }, 'Codex configRequirements/read unavailable')
          return null
        })
    ])

    const config = readRecord(readRecord(configResult).config)
    const requirements = readRecord(readRecord(reqResult).requirements)

    const effectiveModel = readString(config.model) ?? models.find((m) => m.isDefault)?.id ?? null
    const matchedModel = models.find((m) => m.id === effectiveModel) ?? null
    const effectiveEffort =
      readString(config.model_reasoning_effort) ?? matchedModel?.defaultReasoningEffort ?? null
    const effectiveApproval = parseApprovalPolicy(config.approval_policy)
    const effectiveSandbox = parseSandboxValue(config.sandbox_mode)

    const snapshot: HarnessSnapshot = {
      id: 'codex',
      name: 'Codex',
      available: true,
      executable,
      version,
      cwd: cacheKey || null,
      models,
      currentSettings: buildCodexSessionSettings({
        model: effectiveModel,
        effort: effectiveEffort,
        approvalPolicy: effectiveApproval,
        sandbox: effectiveSandbox
      }),
      settingFields: buildCodexSettingFields({
        approvalPolicy: effectiveApproval,
        sandbox: effectiveSandbox,
        allowedApprovalPolicies: Array.isArray(requirements.allowedApprovalPolicies)
          ? requirements.allowedApprovalPolicies
          : null,
        allowedSandboxModes: Array.isArray(requirements.allowedSandboxModes)
          ? requirements.allowedSandboxModes
          : null
      })
    }

    inspectCache.set(cacheKey, snapshot)
    return snapshot
  } catch (error) {
    const version = await versionPromise
    const message = error instanceof Error ? error.message : String(error)
    logger.error({ err: error }, 'Failed to inspect Codex app-server')
    return {
      id: 'codex',
      name: 'Codex',
      available: true,
      executable,
      version,
      cwd: cacheKey || null,
      models: [],
      currentSettings: buildCodexSessionSettings({
        model: null,
        effort: null,
        approvalPolicy: null,
        sandbox: null
      }),
      settingFields: [],
      error: message
    }
  } finally {
    await transport.close().catch(() => undefined)
  }
}

export async function listCodexSessions(
  query: ListHarnessSessionsQuery = {}
): Promise<SessionSummary[]> {
  const executable = await resolveCodexExecutable()
  if (!executable) {
    return []
  }

  const transport = spawnJsonlRpcProcess({
    executable,
    args: ['app-server'],
    cwd: query.cwd || process.cwd(),
    env: { ...process.env }
  })

  try {
    const requester = new JsonlRpcRequester(transport, CODEX_CODEC, 30_000)
    await initializeCodexAppServer(requester, transport)

    const summaries: SessionSummary[] = []
    const seen = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | null = null

    for (let page = 0; page < MAX_SESSION_PAGES; page += 1) {
      const result = await requester.request(
        'thread/list',
        {
          ...(query.cwd ? { cwd: query.cwd } : {}),
          limit: SESSION_PAGE_LIMIT,
          sortKey: 'updated_at',
          sortDirection: 'desc',
          archived: false,
          ...(cursor ? { cursor } : {})
        },
        { timeoutMs: 30_000 }
      )

      const data = readRecord(result).data
      if (Array.isArray(data)) {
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
          const createdSec = readNumber(thread.createdAt)
          const updatedSec = readNumber(thread.recencyAt) ?? readNumber(thread.updatedAt)

          summaries.push({
            id,
            harness: 'codex',
            nativeSessionId: id,
            cwd: readString(thread.cwd) ?? query.cwd ?? '',
            title,
            preview,
            model: readString(thread.model),
            effort: readString(thread.reasoningEffort),
            createdAt: createdSec !== undefined ? createdSec * 1000 : 0,
            updatedAt: updatedSec !== undefined ? updatedSec * 1000 : 0,
            active: false
          })
        }
      }

      const nextCursor = readString(readRecord(result).nextCursor)
      if (!nextCursor || seenCursors.has(nextCursor)) break
      seenCursors.add(nextCursor)
      cursor = nextCursor
    }

    return summaries.sort((left, right) => right.updatedAt - left.updatedAt)
  } finally {
    await transport.close().catch(() => undefined)
  }
}
