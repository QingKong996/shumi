import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

import {
  noopLogger,
  type CoreLogger,
  type HarnessInspectParams,
  type HarnessSnapshot
} from '../../core'
import {
  buildPiModelOptions,
  buildPiSessionSettings,
  buildPiSettingFields,
  extractPiModelRef,
  readRecord,
  readString
} from './protocol-helpers'
import { PiRpcRequester, quoteWindowsCmdArg, spawnPiRpcProcess } from './rpc-transport'

const COMMAND_TIMEOUT_MS = 8_000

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

async function searchPathForPi(): Promise<string | null> {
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

  const dirs = uniquePaths([
    ...rawPaths.flatMap((entry) => entry.split(delimiter)),
    join(homedir(), '.pi', 'agent', 'bin')
  ])
  const names = process.platform === 'win32' ? ['pi.exe', 'pi.cmd', 'pi.bat', 'pi'] : ['pi']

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

export async function resolvePiExecutable(refresh = false): Promise<string | null> {
  if (!refresh && cachedExecutable && isRunnableFile(cachedExecutable)) {
    return cachedExecutable
  }

  const configured = process.env.SHUMI_PI_PATH ?? process.env.PI_BIN
  if (configured && isRunnableFile(configured)) {
    cachedExecutable = configured
    return configured
  }

  const found = await searchPathForPi()
  cachedExecutable = found
  return found
}

async function detectPiVersion(executable: string): Promise<string | null> {
  const isBatch = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable)
  const result = isBatch
    ? await runExecFile(process.env.ComSpec ?? 'cmd.exe', [
        '/d',
        '/s',
        '/c',
        `${quoteWindowsCmdArg(executable)} --version`
      ])
    : await runExecFile(executable, ['--version'])
  const text = `${result.stdout}\n${result.stderr}`.trim()
  const match = text.match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/)
  return match?.[1] ?? (text.split(/\r?\n/)[0] || null)
}

export async function inspectPi(
  params: HarnessInspectParams = {},
  logger: CoreLogger = noopLogger
): Promise<HarnessSnapshot> {
  const cacheKey = params.cwd?.trim() || ''
  if (!params.refresh) {
    const cached = inspectCache.get(cacheKey)
    if (cached) return cached
  }

  const executable = await resolvePiExecutable(params.refresh === true)
  if (!executable) {
    const unavailable: HarnessSnapshot = {
      id: 'pi',
      name: 'Pi',
      available: false,
      executable: null,
      version: null,
      cwd: cacheKey || null,
      models: [],
      currentSettings: buildPiSessionSettings({
        model: null,
        effort: null,
        steeringMode: null
      }),
      settingFields: [],
      error: 'Pi CLI was not found on this machine'
    }
    inspectCache.set(cacheKey, unavailable)
    return unavailable
  }

  const versionPromise = detectPiVersion(executable)
  const transport = spawnPiRpcProcess({
    executable,
    args: ['--mode', 'rpc', '--no-session', '--offline'],
    cwd: cacheKey || process.cwd(),
    env: { ...process.env }
  })

  try {
    const requester = new PiRpcRequester(transport, 15_000)
    const [version, stateRaw, modelsRaw, levelsRaw] = await Promise.all([
      versionPromise,
      requester.request('get_state', undefined, { timeoutMs: 15_000 }),
      requester.request('get_available_models', undefined, { timeoutMs: 15_000 }).catch((err) => {
        logger.warn({ err }, 'Pi get_available_models failed')
        return null
      }),
      requester
        .request('get_available_thinking_levels', undefined, { timeoutMs: 15_000 })
        .catch((err) => {
          logger.warn({ err }, 'Pi get_available_thinking_levels failed')
          return null
        })
    ])

    const state = readRecord(stateRaw)
    const currentModelRef = extractPiModelRef(state.model)
    const currentEffort = readString(state.thinkingLevel)
    const steeringMode = readString(state.steeringMode)
    const levelsData = readRecord(levelsRaw).levels
    const availableLevels = Array.isArray(levelsData)
      ? levelsData.filter((level): level is string => typeof level === 'string')
      : null

    const models = buildPiModelOptions(
      readRecord(modelsRaw).models,
      state.model,
      currentEffort,
      availableLevels
    )

    const snapshot: HarnessSnapshot = {
      id: 'pi',
      name: 'Pi',
      available: true,
      executable,
      version,
      cwd: cacheKey || null,
      models,
      currentSettings: buildPiSessionSettings({
        model: currentModelRef?.id ?? models.find((m) => m.isDefault)?.id ?? null,
        effort: currentEffort,
        steeringMode
      }),
      settingFields: buildPiSettingFields(steeringMode)
    }

    inspectCache.set(cacheKey, snapshot)
    return snapshot
  } catch (error) {
    const version = await versionPromise
    const message = error instanceof Error ? error.message : String(error)
    logger.error({ err: error }, 'Failed to inspect Pi CLI RPC mode')
    return {
      id: 'pi',
      name: 'Pi',
      available: true,
      executable,
      version,
      cwd: cacheKey || null,
      models: [],
      currentSettings: buildPiSessionSettings({
        model: null,
        effort: null,
        steeringMode: null
      }),
      settingFields: [],
      error: message
    }
  } finally {
    await transport.close().catch(() => undefined)
  }
}
