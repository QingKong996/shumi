import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

export const MAX_COMMENT_RATIO = 0.005
export const MAX_SOURCE_LINES = 600
export const MAX_TEST_LINES = 800

const CODE_FILE_RE = /\.(?:ts|tsx|js|mjs|cjs)$/
const TRIPLE_SLASH_DIRECTIVE_RE = /^\/\/\/\s*<(?:reference|amd-module|amd-dependency)\b/
const EXCLUDED_SEGMENTS = new Set(['node_modules', 'dist', 'reports', 'vendor'])

export function collectTargetFiles(rootDir, targets) {
  const results = []
  for (const target of targets) {
    const start = join(rootDir, target.dir)
    if (!existsSync(start)) continue
    walkDir(rootDir, start, target.category, results)
  }
  return results.sort((a, b) => a.path.localeCompare(b.path))
}

function walkDir(rootDir, currentDir, category, out) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (EXCLUDED_SEGMENTS.has(entry.name)) continue
    const full = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      walkDir(rootDir, full, category, out)
    } else if (CODE_FILE_RE.test(entry.name)) {
      out.push({
        absolutePath: full,
        path: relative(rootDir, full).replace(/\\/g, '/'),
        category
      })
    }
  }
}

export function analyzeFileMetrics(filePath, content) {
  const lines = content.split(/\r?\n/)
  const totalLines = lines.length
  let nonEmptyLines = 0
  for (const line of lines) {
    if (line.trim().length > 0) nonEmptyLines += 1
  }

  const lineStarts = computeLineStarts(content)
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : filePath.endsWith('.ts') || filePath.endsWith('.mts') || filePath.endsWith('.cts')
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  )
  const seenRanges = new Set()
  const commentLineNumbers = new Set()

  const recordRanges = (ranges) => {
    if (!ranges) return
    for (const range of ranges) {
      const key = `${range.pos}:${range.end}`
      if (seenRanges.has(key)) continue
      seenRanges.add(key)
      const raw = content.slice(range.pos, range.end)
      if (TRIPLE_SLASH_DIRECTIVE_RE.test(raw.trim())) continue
      const startLine = offsetToLine(lineStarts, range.pos)
      const endLine = offsetToLine(lineStarts, Math.max(range.pos, range.end - 1))
      for (let ln = startLine; ln <= endLine; ln += 1) {
        if (lines[ln - 1]?.trim().length > 0) {
          commentLineNumbers.add(ln)
        }
      }
    }
  }

  const visit = (node) => {
    recordRanges(ts.getLeadingCommentRanges(content, node.pos))
    recordRanges(ts.getTrailingCommentRanges(content, node.end))
    for (const child of node.getChildren(sourceFile)) {
      visit(child)
    }
  }
  visit(sourceFile)

  return {
    path: filePath,
    totalLines,
    nonEmptyLines,
    commentLines: commentLineNumbers.size
  }
}

function computeLineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1)
    }
  }
  return starts
}

function offsetToLine(lineStarts, offset) {
  let low = 0
  let high = lineStarts.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (lineStarts[mid] <= offset) {
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return high + 1
}

export function evaluateCommentRatio(rootDir, maxRatio = MAX_COMMENT_RATIO) {
  const files = collectTargetFiles(rootDir, [
    { dir: 'src', category: 'source' },
    { dir: 'scripts', category: 'source' },
    { dir: 'tests', category: 'test' }
  ])

  let totalNonEmptyLines = 0
  let totalCommentLines = 0
  const commentedFiles = []

  for (const file of files) {
    const content = readFileSync(file.absolutePath, 'utf8')
    const metrics = analyzeFileMetrics(file.path, content)
    totalNonEmptyLines += metrics.nonEmptyLines
    totalCommentLines += metrics.commentLines
    if (metrics.commentLines > 0) {
      commentedFiles.push({
        path: metrics.path,
        commentLines: metrics.commentLines,
        nonEmptyLines: metrics.nonEmptyLines
      })
    }
  }

  commentedFiles.sort((a, b) => b.commentLines - a.commentLines)
  const ratio = totalNonEmptyLines > 0 ? totalCommentLines / totalNonEmptyLines : 0

  return {
    ok: ratio < maxRatio,
    ratio,
    maxRatio,
    totalFiles: files.length,
    totalNonEmptyLines,
    totalCommentLines,
    commentedFiles
  }
}

export function evaluateLineLimits(
  rootDir,
  limits = { source: MAX_SOURCE_LINES, test: MAX_TEST_LINES }
) {
  const files = collectTargetFiles(rootDir, [
    { dir: 'src', category: 'source' },
    { dir: 'scripts', category: 'source' },
    { dir: 'tests', category: 'test' }
  ])

  const violations = []
  let maxSource = { path: '', lines: 0 }
  let maxTest = { path: '', lines: 0 }

  for (const file of files) {
    const content = readFileSync(file.absolutePath, 'utf8')
    const totalLines = content.split(/\r?\n/).length
    const limit = file.category === 'test' ? limits.test : limits.source

    if (file.category === 'test' && totalLines > maxTest.lines) {
      maxTest = { path: file.path, lines: totalLines }
    } else if (file.category === 'source' && totalLines > maxSource.lines) {
      maxSource = { path: file.path, lines: totalLines }
    }

    if (totalLines > limit) {
      violations.push({
        path: file.path,
        category: file.category,
        lines: totalLines,
        limit
      })
    }
  }

  violations.sort((a, b) => b.lines - a.lines)

  return {
    ok: violations.length === 0,
    totalFiles: files.length,
    limits,
    maxSource,
    maxTest,
    violations
  }
}
