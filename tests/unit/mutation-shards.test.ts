import { describe, expect, it } from 'vitest'

import {
  MAX_GITHUB_SHARDS,
  planMutationShards,
  resolveMutationFiles
} from '../../scripts/mutation-shards.mjs'
import strykerConfig from '../../stryker.config.mjs'

describe('mutation-shards automatic sharding', () => {
  it('caps shards at GitHub Actions limit (16) and partitions all files without duplicates or loss', () => {
    const manyFiles = Array.from({ length: 40 }, (_, i) => ({
      path: `src/mod/file-${String(i).padStart(2, '0')}.ts`,
      lines: ((i * 73) % 400) + 50
    }))

    const plan = planMutationShards(manyFiles, 32)
    expect(plan.totalShards).toBe(MAX_GITHUB_SHARDS)
    expect(plan.include).toHaveLength(16)

    const assigned = plan.include.flatMap((s) => s.files)
    expect(assigned).toHaveLength(40)
    expect(new Set(assigned)).toEqual(new Set(manyFiles.map((f) => f.path)))

    const shardLoads = plan.include.map((s) => s.lines)
    expect(Math.max(...shardLoads) - Math.min(...shardLoads)).toBeLessThan(350)
  })

  it('creates one shard per file when file count is within the 16-shard cap', () => {
    const small = [
      { path: 'src/a.ts', lines: 100 },
      { path: 'src/b.ts', lines: 250 },
      { path: 'src/c.ts', lines: 50 }
    ]

    const plan = planMutationShards(small, 16)
    expect(plan.totalShards).toBe(3)
    expect(plan.include.map((s) => s.files.length)).toEqual([1, 1, 1])
  })

  it('resolves real stryker.config.mjs mutate patterns excluding barrel files', () => {
    const files = resolveMutationFiles(process.cwd(), strykerConfig.mutate)
    expect(files.length).toBeGreaterThan(10)
    expect(files.some((f) => f.path === 'src/core/index.ts')).toBe(false)
    expect(files.some((f) => f.path === 'src/core/engine/index.ts')).toBe(false)
    expect(files.some((f) => f.path === 'src/web/lib/autoscroll.ts')).toBe(true)

    const plan = planMutationShards(files, MAX_GITHUB_SHARDS)
    expect(plan.totalShards).toBeLessThanOrEqual(16)
    expect(plan.include.flatMap((s) => s.files).sort()).toEqual(files.map((f) => f.path).sort())
  })
})
