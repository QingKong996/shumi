export type NativeChatEditPatchHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export type NativeChatEditPatch = {
  filePath?: string
  hunks: NativeChatEditPatchHunk[]
}

export function getRuntimePathBasename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, '')
  if (!cleaned) return path
  const parts = cleaned.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

const BOUNDED_MARKER = /\n?\[(?:truncated|output truncated)[^\]]*\]\s*$/i

export function stripBoundedTextMarker(text: string): { text: string; truncated: boolean } {
  const match = BOUNDED_MARKER.exec(text)
  if (!match) {
    return { text, truncated: false }
  }
  return { text: text.slice(0, match.index), truncated: true }
}

export function formatNativeChatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0s'
  if (seconds < 60) {
    return seconds < 10 ? `${seconds.toFixed(1)}s` : `${Math.round(seconds)}s`
  }
  const mins = Math.floor(seconds / 60)
  const rem = Math.round(seconds % 60)
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`
}
