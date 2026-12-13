import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import pino from 'pino'
import pretty from 'pino-pretty'

export const MAX_GITHUB_SHARDS = 16

function globToRegExp(pattern) {
  const normalized = pattern.replace(/\\/g, '/')
  let regex = '^'
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i]
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?'
          i += 2
        } else {
          regex += '.*'
          i += 1
        }
      } else {
        regex += '[^/]*'
      }
    } else if (ch === '?') {
      regex += '[^/]'
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`
    } else {
      regex += ch
    }
  }
  regex += '$'
  return new RegExp(regex)
}

function walkSourceFiles(rootDir, currentDir, out) {
  if (!existsSync(currentDir)) return
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'vendor') {
      continue
    }
    const full = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      walkSourceFiles(rootDir, full, out)
    } else if (/\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(relative(rootDir, full).replace(/\\/g, '/'))
    }
  }
}

export function resolveMutationFiles(rootDir, patterns) {
  const candidates = []
  walkSourceFiles(rootDir, resolve(rootDir, 'src'), candidates)

  const includes = []
  const excludes = []
  for (const raw of patterns) {
    if (raw.startsWith('!')) {
      excludes.push(globToRegExp(raw.slice(1)))
    } else {
      includes.push(globToRegExp(raw))
    }
  }

  return candidates
    .filter((file) => includes.some((re) => re.test(file)) && !excludes.some((re) => re.test(file)))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => ({
      path: file,
      lines: readFileSync(resolve(rootDir, file), 'utf8').split(/\r?\n/).length
    }))
}

export function planMutationShards(weightedFiles, requestedMaxShards = MAX_GITHUB_SHARDS) {
  const cappedMax = Math.max(1, Math.min(Math.floor(requestedMaxShards), MAX_GITHUB_SHARDS))
  if (weightedFiles.length === 0) {
    return { totalShards: 0, include: [] }
  }

  const shardCount = Math.min(weightedFiles.length, cappedMax)
  const bins = Array.from({ length: shardCount }, (_, idx) => ({
    index: idx,
    lines: 0,
    files: []
  }))

  const sorted = [...weightedFiles].sort(
    (a, b) => b.lines - a.lines || a.path.localeCompare(b.path)
  )

  for (const file of sorted) {
    bins.sort((a, b) => a.lines - b.lines || a.index - b.index)
    bins[0].files.push(file.path)
    bins[0].lines += file.lines
  }

  bins.sort((a, b) => a.index - b.index)
  const include = bins.map((bin, idx) => ({
    shard: idx + 1,
    total: shardCount,
    name: `shard-${String(idx + 1).padStart(2, '0')}`,
    lines: bin.lines,
    files: [...bin.files].sort((a, b) => a.localeCompare(b))
  }))

  return { totalShards: shardCount, include }
}

async function loadMutatePatterns(rootDir) {
  const configPath = resolve(rootDir, 'stryker.config.mjs')
  const loaded = await import(pathToFileURL(configPath).href)
  const config = loaded.default ?? loaded
  return Array.isArray(config.mutate) ? config.mutate : []
}

function createLogger() {
  return pino(
    { level: process.env.LOG_LEVEL ?? 'info' },
    pretty({
      sync: true,
      colorize: Boolean(process.stdout.isTTY),
      translateTime: 'HH:MM:ss',
      ignore: 'pid,hostname'
    })
  )
}

function parseMaxShards(args) {
  const idx = args.indexOf('--max-shards')
  if (idx >= 0 && args[idx + 1]) {
    const parsed = Number(args[idx + 1])
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new Error(`Invalid --max-shards value: ${args[idx + 1]}`)
    }
    return parsed
  }
  return MAX_GITHUB_SHARDS
}

function runStryker(rootDir, shard) {
  return new Promise((resolveRun, rejectRun) => {
    const mutateArg = shard.files.join(',')
    const child = spawn(`npx stryker run --ignoreStatic --mutate "${mutateArg}"`, {
      cwd: rootDir,
      stdio: 'inherit',
      shell: true,
      env: {
        ...process.env,
        STRYKER_SHARD: shard.name
      }
    })
    child.on('error', rejectRun)
    child.on('close', (code) => {
      if (code === 0) resolveRun()
      else rejectRun(new Error(`Stryker ${shard.name} exited with code ${code ?? 1}`))
    })
  })
}

async function main() {
  const logger = createLogger()
  const rootDir = resolve(process.cwd())
  const args = process.argv.slice(2)
  const maxShards = parseMaxShards(args)
  const patterns = await loadMutatePatterns(rootDir)
  const files = resolveMutationFiles(rootDir, patterns)
  const plan = planMutationShards(files, maxShards)

  if (args.includes('--plan')) {
    const matrix = { include: plan.include }
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `matrix=${JSON.stringify(matrix)}\nhas-shards=${plan.totalShards > 0 ? 'true' : 'false'}\n`
      )
    }
    logger.info(
      {
        totalFiles: files.length,
        totalShards: plan.totalShards,
        maxShards: Math.min(maxShards, MAX_GITHUB_SHARDS),
        shards: plan.include.map((s) => ({ name: s.name, files: s.files.length, lines: s.lines }))
      },
      'Planned mutation shards'
    )
    return
  }

  const runIdx = args.indexOf('--run')
  if (runIdx >= 0 && args[runIdx + 1]) {
    const shardNumber = Number(args[runIdx + 1])
    const shard = plan.include.find((entry) => entry.shard === shardNumber)
    if (!shard) {
      throw new Error(`Mutation shard ${args[runIdx + 1]} out of range (1..${plan.totalShards})`)
    }
    logger.info(
      { shard: shard.name, total: shard.total, files: shard.files, lines: shard.lines },
      'Running mutation shard'
    )
    await runStryker(rootDir, shard)
    return
  }

  throw new Error(
    'Usage: node scripts/mutation-shards.mjs --plan | --run <shard> [--max-shards 16]'
  )
}

const isDirectEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isDirectEntry) {
  main().catch((error) => {
    createLogger().error(
      { err: error instanceof Error ? error.message : String(error) },
      'Mutation sharding failed'
    )
    process.exitCode = 1
  })
}
