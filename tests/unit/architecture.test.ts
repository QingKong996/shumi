import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { evaluateUnidirectionalDeps } from '../../scripts/dependency-check.mjs'

describe('Architecture unidirectional dependency boundaries', () => {
  it('enforces all dependency-cruiser rules and zero circular imports across src/', async () => {
    const report = await evaluateUnidirectionalDeps(process.cwd())
    expect(report.violations).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.rulesChecked).toBeGreaterThanOrEqual(20)
    expect(report.totalModules).toBeGreaterThan(50)
  }, 15_000)

  it('rejects circular imports, reverse layer edges, cross-adapter imports, and composition-root imports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shumi-deps-'))
    try {
      mkdirSync(join(dir, 'src/core/ports'), { recursive: true })
      mkdirSync(join(dir, 'src/adapters/alpha'), { recursive: true })
      mkdirSync(join(dir, 'src/adapters/beta'), { recursive: true })
      mkdirSync(join(dir, 'src/server'), { recursive: true })
      mkdirSync(join(dir, 'src/web/lib'), { recursive: true })
      mkdirSync(join(dir, 'src/web/hooks'), { recursive: true })

      writeFileSync(join(dir, 'src/core/a.ts'), "import { b } from './b'\nexport const a = b\n")
      writeFileSync(join(dir, 'src/core/b.ts'), "import { a } from './a'\nexport const b = a\n")
      writeFileSync(
        join(dir, 'src/core/ports/bad.ts'),
        "import { alpha } from '../../adapters/alpha/index'\nexport const bad = alpha\n"
      )
      writeFileSync(
        join(dir, 'src/adapters/alpha/index.ts'),
        "import { beta } from '../beta/index'\nexport const alpha = beta\n"
      )
      writeFileSync(join(dir, 'src/adapters/beta/index.ts'), 'export const beta = 1\n')
      writeFileSync(
        join(dir, 'src/server/app.ts'),
        "import { beta } from '../adapters/beta/index'\nimport { boot } from './index'\nexport const x = beta + boot\n"
      )
      writeFileSync(join(dir, 'src/server/index.ts'), 'export const boot = 1\n')
      writeFileSync(
        join(dir, 'src/web/lib/reverse.ts'),
        "import { h } from '../hooks/h'\nexport const r = h\n"
      )
      writeFileSync(join(dir, 'src/web/hooks/h.ts'), 'export const h = 1\n')

      const report = await evaluateUnidirectionalDeps(
        dir,
        resolve(process.cwd(), '.dependency-cruiser.mjs')
      )
      expect(report.ok).toBe(false)
      const rules = new Set(report.violations.map((v) => v.rule))
      expect(rules).toEqual(
        new Set([
          'no-circular',
          'core-no-outer-layers',
          'core-ports-unidirectional',
          'adapters-no-cross-adapter-imports',
          'server-app-ports-only',
          'no-import-composition-roots',
          'web-lib-unidirectional'
        ])
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15_000)
})
