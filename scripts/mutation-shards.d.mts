export const MAX_GITHUB_SHARDS: number

export type WeightedFile = {
  path: string
  lines: number
}

export type MutationShard = {
  shard: number
  total: number
  name: string
  lines: number
  files: string[]
}

export type MutationShardPlan = {
  totalShards: number
  include: MutationShard[]
}

export function resolveMutationFiles(rootDir: string, patterns: string[]): WeightedFile[]
export function planMutationShards(
  weightedFiles: WeightedFile[],
  requestedMaxShards?: number
): MutationShardPlan
