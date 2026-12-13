import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pino from 'pino'
import pretty from 'pino-pretty'

import {
  parseGitLogCommits,
  validateCommitMessages,
  validatePrBody,
  validatePrTitle
} from './pr-format.mjs'

const PROTECTED_BRANCHES = new Set(['main', 'master', 'HEAD'])
const FAILURE_CONCLUSIONS = new Set([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'startup_failure',
  'stale'
])

export function parsePrFlowArgs(argv) {
  const options = {
    base: 'master',
    title: null,
    body: null,
    bodyFile: null,
    mergeMethod: 'squash',
    deleteBranch: true,
    skipCheck: false,
    waitOnly: false,
    validateOnly: false,
    pollSeconds: 10,
    timeoutMinutes: 30,
    help: false
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    switch (arg) {
      case '--help':
      case '-h':
        options.help = true
        break
      case '--base':
        options.base = requireArgValue(argv, ++i, '--base')
        break
      case '--title':
        options.title = requireArgValue(argv, ++i, '--title')
        break
      case '--body':
        options.body = requireArgValue(argv, ++i, '--body')
        break
      case '--body-file':
        options.bodyFile = requireArgValue(argv, ++i, '--body-file')
        break
      case '--squash':
        options.mergeMethod = 'squash'
        break
      case '--merge':
        options.mergeMethod = 'merge'
        break
      case '--rebase':
        options.mergeMethod = 'rebase'
        break
      case '--no-delete-branch':
        options.deleteBranch = false
        break
      case '--skip-check':
        options.skipCheck = true
        break
      case '--wait-only':
        options.waitOnly = true
        break
      case '--validate-only':
        options.validateOnly = true
        break
      case '--poll-seconds': {
        const value = Number(requireArgValue(argv, ++i, '--poll-seconds'))
        if (!Number.isFinite(value) || value < 2) {
          throw new Error(`Invalid --poll-seconds value: ${argv[i]}`)
        }
        options.pollSeconds = value
        break
      }
      case '--timeout-minutes': {
        const value = Number(requireArgValue(argv, ++i, '--timeout-minutes'))
        if (!Number.isFinite(value) || value < 1) {
          throw new Error(`Invalid --timeout-minutes value: ${argv[i]}`)
        }
        options.timeoutMinutes = value
        break
      }
      default:
        throw new Error(`Unknown option: ${arg}. Use --help to view usage.`)
    }
  }

  return options
}

function requireArgValue(argv, index, flag) {
  const value = argv[index]
  if (!value || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`)
  }
  return value
}

export function assertFeatureBranch(branch, base) {
  const trimmed = branch.trim()
  if (!trimmed || PROTECTED_BRANCHES.has(trimmed)) {
    throw new Error(`Refusing to run PR flow from protected or detached branch: "${trimmed}"`)
  }
  if (trimmed === base) {
    throw new Error(`Current branch "${trimmed}" matches base branch "${base}"`)
  }
}

export function evaluateWorkflowRuns(runs) {
  const prRuns = runs.filter((run) => run.event === 'pull_request')
  const relevant = prRuns.length > 0 ? prRuns : runs
  if (relevant.length === 0) {
    return { state: 'waiting', failedRuns: [], activeRuns: [] }
  }

  const failedRuns = relevant.filter(
    (run) => run.status === 'completed' && FAILURE_CONCLUSIONS.has(run.conclusion ?? '')
  )
  if (failedRuns.length > 0) {
    return { state: 'failed', failedRuns, activeRuns: [] }
  }

  const activeRuns = relevant.filter((run) => run.status !== 'completed')
  if (activeRuns.length > 0) {
    return { state: 'running', failedRuns: [], activeRuns }
  }

  const allSucceeded = relevant.every(
    (run) =>
      run.conclusion === 'success' || run.conclusion === 'skipped' || run.conclusion === 'neutral'
  )
  return {
    state: allSucceeded ? 'passed' : 'failed',
    failedRuns: allSucceeded ? [] : relevant.filter((run) => run.conclusion !== 'success'),
    activeRuns: []
  }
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

function execCommand(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      shell: false
    })
    let stdout = ''
    let stderr = ''
    if (!options.inherit) {
      child.stdout?.on('data', (chunk) => {
        stdout += String(chunk)
      })
      child.stderr?.on('data', (chunk) => {
        stderr += String(chunk)
      })
    }
    child.on('error', rejectRun)
    child.on('close', (code) => {
      if (code === 0) {
        resolveRun({ stdout: stdout.trim(), stderr: stderr.trim() })
      } else {
        const detail = stderr.trim() || stdout.trim() || `exit code ${code ?? 1}`
        rejectRun(new Error(`${command} ${args.join(' ')} failed: ${detail}`))
      }
    })
  })
}

function runShell(cmd) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(cmd, { cwd: process.cwd(), stdio: 'inherit', shell: true })
    child.on('error', rejectRun)
    child.on('close', (code) => {
      if (code === 0) resolveRun()
      else rejectRun(new Error(`${cmd} failed with exit code ${code ?? 1}`))
    })
  })
}

function sleep(ms) {
  return new Promise((resolveTimer) => setTimeout(resolveTimer, ms))
}

async function resolveBaseRef(base) {
  try {
    await execCommand('git', ['rev-parse', '--verify', `origin/${base}`])
    return `origin/${base}`
  } catch {
    return base
  }
}

async function findExistingOpenPr(branch) {
  try {
    const { stdout } = await execCommand('gh', [
      'pr',
      'view',
      branch,
      '--json',
      'number,url,state,title,body,baseRefName'
    ])
    const existing = JSON.parse(stdout)
    return existing.state === 'OPEN' ? existing : null
  } catch {
    return null
  }
}

function readCliBody(options) {
  if (options.bodyFile) {
    return readFileSync(resolve(options.bodyFile), 'utf8')
  }
  return options.body
}

async function validateCommitsAndPrMetadata(branch, options, existingPr, logger) {
  const targetBase = existingPr?.baseRefName || options.base
  const baseRef = await resolveBaseRef(targetBase)
  const { stdout } = await execCommand('git', [
    'log',
    '--no-merges',
    `${baseRef}..HEAD`,
    '--format=%H%x1f%s%x1f%b%x1e'
  ])
  const commits = parseGitLogCommits(stdout)
  const commitResult = validateCommitMessages(commits)
  if (!commitResult.ok) {
    logger.error({ violations: commitResult.violations }, 'Commit message format check failed')
    throw new Error(commitResult.violations.join('; '))
  }
  logger.info({ commits: commits.length, baseRef }, 'Commit message format check passed')

  const cliBody = readCliBody(options)
  const effectiveTitle = options.title ?? existingPr?.title ?? null
  const effectiveBody = cliBody ?? existingPr?.body ?? null

  const titleResult = validatePrTitle(effectiveTitle)
  const bodyResult = validatePrBody(effectiveBody)
  const prViolations = [...titleResult.violations, ...bodyResult.violations]
  if (prViolations.length > 0) {
    logger.error({ violations: prViolations }, 'PR title/body format check failed')
    throw new Error(prViolations.join('; '))
  }
  logger.info({ branch, title: effectiveTitle }, 'PR title and body format check passed')

  return { effectiveTitle, effectiveBody, hasCliUpdate: Boolean(options.title || cliBody) }
}

async function ensureOpenPr(branch, options, existingPr, metadata, logger) {
  if (existingPr) {
    if (metadata.hasCliUpdate) {
      const editArgs = ['pr', 'edit', String(existingPr.number)]
      if (options.title) editArgs.push('--title', options.title)
      if (options.bodyFile) editArgs.push('--body-file', resolve(options.bodyFile))
      else if (options.body) editArgs.push('--body', options.body)
      await execCommand('gh', editArgs, { inherit: true })
    }
    logger.info({ pr: existingPr.number, url: existingPr.url }, 'Using existing open PR')
    return existingPr
  }

  const createArgs = [
    'pr',
    'create',
    '--base',
    options.base,
    '--head',
    branch,
    '--title',
    metadata.effectiveTitle
  ]
  if (options.bodyFile) {
    createArgs.push('--body-file', resolve(options.bodyFile))
  } else {
    createArgs.push('--body', metadata.effectiveBody)
  }

  logger.info({ base: options.base, head: branch }, 'Creating pull request')
  await execCommand('gh', createArgs, { inherit: true })
  const created = await findExistingOpenPr(branch)
  if (!created) {
    throw new Error(`Failed to resolve created PR for branch "${branch}"`)
  }
  logger.info({ pr: created.number, url: created.url }, 'Pull request created')
  return created
}

async function waitForCi(sha, prNumber, options, logger) {
  const deadline = Date.now() + options.timeoutMinutes * 60_000
  let lastSummary = ''

  while (Date.now() < deadline) {
    const { stdout } = await execCommand('gh', [
      'run',
      'list',
      '--commit',
      sha,
      '--json',
      'databaseId,status,conclusion,workflowName,event,url'
    ])
    const runs = JSON.parse(stdout)
    const status = evaluateWorkflowRuns(runs)
    const summary = `${status.state}:${runs.map((r) => `${r.workflowName}=${r.status}/${r.conclusion ?? ''}`).join(',')}`
    if (summary !== lastSummary) {
      logger.info(
        {
          pr: prNumber,
          state: status.state,
          runs: runs.map((r) => ({
            id: r.databaseId,
            workflow: r.workflowName,
            status: r.status,
            conclusion: r.conclusion
          }))
        },
        'CI workflow status update'
      )
      lastSummary = summary
    }

    if (status.state === 'failed') {
      const urls = status.failedRuns.map((r) => r.url).filter(Boolean)
      throw new Error(`CI failed for PR #${prNumber}: ${urls.join(', ') || 'check GitHub Actions'}`)
    }

    if (status.state === 'passed') {
      const prCheckRaw = await execCommand('gh', [
        'pr',
        'view',
        String(prNumber),
        '--json',
        'mergeable,statusCheckRollup'
      ])
      const prInfo = JSON.parse(prCheckRaw.stdout)
      const checks = Array.isArray(prInfo.statusCheckRollup) ? prInfo.statusCheckRollup : []
      const pending = checks.filter((c) => c.status !== 'COMPLETED')
      const failed = checks.filter(
        (c) =>
          c.status === 'COMPLETED' && FAILURE_CONCLUSIONS.has((c.conclusion ?? '').toLowerCase())
      )
      if (failed.length > 0) {
        throw new Error(
          `PR #${prNumber} has failing checks: ${failed.map((c) => c.name).join(', ')}`
        )
      }
      if (pending.length === 0) {
        logger.info({ pr: prNumber, totalChecks: checks.length }, 'All PR CI checks passed')
        return
      }
    }

    await sleep(options.pollSeconds * 1000)
  }

  throw new Error(`Timed out after ${options.timeoutMinutes}m waiting for PR #${prNumber} CI`)
}

async function main() {
  const logger = createLogger()
  const options = parsePrFlowArgs(process.argv.slice(2))
  if (options.help) {
    logger.info(
      {
        usage:
          'npm run pr:flow -- [--base master] [--title "..."] [--body-file path] [--squash|--merge|--rebase] [--no-delete-branch] [--skip-check] [--wait-only] [--validate-only]'
      },
      'One-click PR -> validate commit/PR format -> wait CI -> auto-merge workflow'
    )
    return
  }

  const branch = (await execCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout
  assertFeatureBranch(branch, options.base)

  const existingPr = await findExistingOpenPr(branch)
  const metadata = await validateCommitsAndPrMetadata(branch, options, existingPr, logger)

  if (options.validateOnly) {
    logger.info({ branch }, 'Commit and PR format validation passed (--validate-only)')
    return
  }

  const dirty = (await execCommand('git', ['status', '--porcelain'])).stdout
  if (dirty.length > 0) {
    throw new Error('Working tree has uncommitted changes. Commit or stash before running pr:flow.')
  }

  if (!options.skipCheck) {
    logger.info({}, 'Running local precommit checks before push')
    await runShell('npm run check:precommit')
  }

  logger.info({ branch }, 'Pushing branch to origin')
  await execCommand('git', ['push', '-u', 'origin', branch], { inherit: true })

  const sha = (await execCommand('git', ['rev-parse', 'HEAD'])).stdout
  const pr = await ensureOpenPr(branch, options, existingPr, metadata, logger)
  await waitForCi(sha, pr.number, options, logger)

  if (options.waitOnly) {
    logger.info({ pr: pr.number, url: pr.url }, 'CI passed (--wait-only set, skipping merge)')
    return
  }

  const mergeArgs = ['pr', 'merge', String(pr.number), `--${options.mergeMethod}`]
  if (options.deleteBranch) {
    mergeArgs.push('--delete-branch')
  }
  logger.info({ pr: pr.number, method: options.mergeMethod }, 'Merging pull request')
  await execCommand('gh', mergeArgs, { inherit: true })

  await execCommand('git', ['checkout', options.base], { inherit: true })
  await execCommand('git', ['pull', '--ff-only', 'origin', options.base], { inherit: true })
  logger.info({ pr: pr.number, base: options.base }, 'PR merged and local base branch synced')
}

const isDirectEntry =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))

if (isDirectEntry) {
  main().catch((error) => {
    createLogger().error(
      { err: error instanceof Error ? error.message : String(error) },
      'PR flow failed'
    )
    process.exitCode = 1
  })
}
