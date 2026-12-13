export const MAX_COMMENT_RATIO: number
export const MAX_SOURCE_LINES: number
export const MAX_TEST_LINES: number

export type TargetCategory = 'source' | 'test'

export type TargetSpec = {
  dir: string
  category: TargetCategory
}

export type CollectedFile = {
  absolutePath: string
  path: string
  category: TargetCategory
}

export type FileMetrics = {
  path: string
  totalLines: number
  nonEmptyLines: number
  commentLines: number
}

export type CommentRatioReport = {
  ok: boolean
  ratio: number
  maxRatio: number
  totalFiles: number
  totalNonEmptyLines: number
  totalCommentLines: number
  commentedFiles: Array<{ path: string; commentLines: number; nonEmptyLines: number }>
}

export type LineLimitsReport = {
  ok: boolean
  totalFiles: number
  limits: { source: number; test: number }
  maxSource: { path: string; lines: number }
  maxTest: { path: string; lines: number }
  violations: Array<{ path: string; category: TargetCategory; lines: number; limit: number }>
}

export function collectTargetFiles(rootDir: string, targets: TargetSpec[]): CollectedFile[]
export function analyzeFileMetrics(filePath: string, content: string): FileMetrics
export function evaluateCommentRatio(rootDir: string, maxRatio?: number): CommentRatioReport
export function evaluateLineLimits(
  rootDir: string,
  limits?: { source: number; test: number }
): LineLimitsReport
