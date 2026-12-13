import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  analyzeFileMetrics,
  evaluateCommentRatio,
  evaluateLineLimits
} from '../../scripts/quality-metrics.mjs'

describe('quality-metrics static checks', () => {
  it('tokenizes real comments while ignoring URLs in strings and triple-slash directives', () => {
    const sample = [
      '/// <reference types="vite/client" />',
      'const url = "https://example.com/a//b/*not-a-comment*/"',
      'const re = /\\/\\* not comment \\*\\//',
      '// real line comment',
      '/* multi',
      '   block comment */',
      'export const x = 1'
    ].join('\n')

    const metrics = analyzeFileMetrics('sample.ts', sample)
    expect(metrics.totalLines).toBe(7)
    expect(metrics.nonEmptyLines).toBe(7)
    expect(metrics.commentLines).toBe(3)
  })

  it('enforces aggregate comment ratio < 0.5% and separate source/test line limits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shumi-metrics-'))
    try {
      mkdirSync(join(dir, 'src'), { recursive: true })
      mkdirSync(join(dir, 'src/core/vendor'), { recursive: true })
      mkdirSync(join(dir, 'tests'), { recursive: true })

      writeFileSync(
        join(dir, 'src/big.ts'),
        Array.from({ length: 12 }, (_, i) => `export const a${i} = ${i}`).join('\n')
      )
      writeFileSync(
        join(dir, 'src/core/vendor/ignored.ts'),
        Array.from({ length: 50 }, () => '// vendor comment').join('\n')
      )
      writeFileSync(
        join(dir, 'tests/t.test.ts'),
        ['// test comment', ...Array.from({ length: 14 }, (_, i) => `const t${i} = ${i}`)].join(
          '\n'
        )
      )

      const commentFail = evaluateCommentRatio(dir, 0.005)
      expect(commentFail.ok).toBe(false)
      expect(commentFail.totalCommentLines).toBe(1)

      const lineLimitsFail = evaluateLineLimits(dir, { source: 10, test: 20 })
      expect(lineLimitsFail.ok).toBe(false)
      expect(lineLimitsFail.violations).toEqual([
        { path: 'src/big.ts', category: 'source', lines: 12, limit: 10 }
      ])

      const lineLimitsPass = evaluateLineLimits(dir, { source: 15, test: 20 })
      expect(lineLimitsPass.ok).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
