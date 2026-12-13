import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import pino from 'pino'
import pretty from 'pino-pretty'

import { evaluateUnidirectionalDeps } from './dependency-check.mjs'
import {
  evaluateCommentRatio,
  evaluateLineLimits,
  MAX_COMMENT_RATIO,
  MAX_SOURCE_LINES,
  MAX_TEST_LINES
} from './quality-metrics.mjs'

const ROOT_DIR = resolve(process.cwd())

const logger = pino(
  { level: process.env.LOG_LEVEL ?? 'info' },
  pretty({
    sync: true,
    colorize: Boolean(process.stdout.isTTY),
    translateTime: 'HH:MM:ss',
    ignore: 'pid,hostname'
  })
)

function runNpmScript(scriptName) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(`npm run ${scriptName}`, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      shell: true
    })
    child.on('error', rejectRun)
    child.on('close', (code) => {
      if (code === 0) {
        resolveRun()
      } else {
        rejectRun(new Error(`npm run ${scriptName} exited with code ${code ?? 1}`))
      }
    })
  })
}

const LAYERS = {
  comments: {
    description: `Check aggregate comment ratio < ${(MAX_COMMENT_RATIO * 100).toFixed(1)}%`,
    async run() {
      const result = evaluateCommentRatio(ROOT_DIR, MAX_COMMENT_RATIO)
      const pct = `${(result.ratio * 100).toFixed(3)}%`
      const limitPct = `${(result.maxRatio * 100).toFixed(1)}%`
      if (!result.ok) {
        logger.error(
          {
            ratio: pct,
            limit: `< ${limitPct}`,
            commentLines: result.totalCommentLines,
            nonEmptyLines: result.totalNonEmptyLines,
            topCommentedFiles: result.commentedFiles.slice(0, 10)
          },
          'Comment ratio exceeds limit'
        )
        throw new Error(`Comment ratio ${pct} must be < ${limitPct}`)
      }
      logger.info(
        {
          ratio: pct,
          limit: `< ${limitPct}`,
          commentLines: result.totalCommentLines,
          nonEmptyLines: result.totalNonEmptyLines,
          files: result.totalFiles
        },
        'Comment ratio check passed'
      )
    }
  },
  lines: {
    description: `Enforce max file lines (source <= ${MAX_SOURCE_LINES}, tests <= ${MAX_TEST_LINES})`,
    async run() {
      const result = evaluateLineLimits(ROOT_DIR, {
        source: MAX_SOURCE_LINES,
        test: MAX_TEST_LINES
      })
      if (!result.ok) {
        logger.error(
          { limits: result.limits, violations: result.violations },
          'God-file line limit exceeded'
        )
        throw new Error(`${result.violations.length} file(s) exceed line limit`)
      }
      logger.info(
        {
          files: result.totalFiles,
          maxSource: result.maxSource,
          maxTest: result.maxTest,
          limits: result.limits
        },
        'File line limit check passed'
      )
    }
  },
  deps: {
    description: 'Enforce unidirectional module dependencies and zero circular imports',
    async run() {
      const result = await evaluateUnidirectionalDeps(ROOT_DIR)
      if (!result.ok) {
        logger.error(
          { violations: result.violations, rulesChecked: result.rulesChecked },
          'Unidirectional dependency check failed'
        )
        throw new Error(`${result.violations.length} dependency violation(s) detected`)
      }
      logger.info(
        {
          modules: result.totalModules,
          dependencies: result.totalDependencies,
          rulesChecked: result.rulesChecked
        },
        'Unidirectional dependency check passed'
      )
    }
  },
  typecheck: {
    description: 'Run TypeScript checks across core, server, web, and tests',
    run: () => runNpmScript('typecheck')
  },
  build: {
    description: 'Build production web bundle with Vite',
    run: () => runNpmScript('build:web')
  },
  unit: {
    description: 'Run unit and architecture boundary tests',
    run: () => runNpmScript('test:unit')
  },
  property: {
    description: 'Run fast-check property tests',
    run: () => runNpmScript('test:property')
  },
  e2e: {
    description: 'Run Playwright end-to-end tests',
    run: () => runNpmScript('test:e2e')
  }
}

const PRESETS = {
  static: ['comments', 'lines', 'deps', 'typecheck'],
  fast: ['comments', 'lines', 'deps', 'typecheck', 'unit', 'property'],
  precommit: ['comments', 'lines', 'deps', 'typecheck', 'unit', 'property'],
  ci: ['comments', 'lines', 'deps', 'typecheck', 'build', 'unit', 'property', 'e2e'],
  all: ['comments', 'lines', 'deps', 'typecheck', 'build', 'unit', 'property', 'e2e']
}

function expandSelection(args) {
  const requested = args.length > 0 ? args : ['all']
  const ordered = []
  const seen = new Set()

  for (const token of requested) {
    if (token in PRESETS) {
      for (const layer of PRESETS[token]) {
        if (!seen.has(layer)) {
          seen.add(layer)
          ordered.push(layer)
        }
      }
      continue
    }
    if (token in LAYERS) {
      if (!seen.has(token)) {
        seen.add(token)
        ordered.push(token)
      }
      continue
    }
    throw new Error(`Unknown check layer or preset: "${token}". Use --list to view options.`)
  }

  return ordered
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--list') || args.includes('--help') || args.includes('-h')) {
    logger.info(
      {
        presets: PRESETS,
        layers: Object.fromEntries(
          Object.entries(LAYERS).map(([name, def]) => [name, def.description])
        )
      },
      'Available check presets and layers'
    )
    return
  }

  const layersToRun = expandSelection(args)
  const startedAll = Date.now()
  logger.info({ layers: layersToRun }, 'Starting Shumi checks')

  for (const name of layersToRun) {
    const started = Date.now()
    logger.info({ layer: name }, `Running layer: ${name}`)
    await LAYERS[name].run()
    logger.info({ layer: name, durationMs: Date.now() - started }, `Passed layer: ${name}`)
  }

  logger.info(
    { layers: layersToRun, durationMs: Date.now() - startedAll },
    'All requested checks passed'
  )
}

main().catch((error) => {
  logger.error(
    { err: error instanceof Error ? error.message : String(error) },
    'Check pipeline failed'
  )
  process.exitCode = 1
})
