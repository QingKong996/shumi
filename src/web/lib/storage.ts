import type { SessionSummary } from '@core/protocol'

const MANUAL_DIRS_KEY = 'shumi.manualDirs.v1'
const MANUAL_PROJECTS_KEY = 'shumi.manualProjects.v1'
const SELECTED_HARNESS_KEY = 'shumi.selectedHarness.v1'
const SELECTED_DIR_KEY = 'shumi.selectedDir.v1'
const COLLAPSED_DIRS_KEY = 'shumi.collapsedDirs.v1'
const TRACKED_SESSIONS_KEY = 'shumi.trackedSessions.v1'
const THEME_KEY = 'shumi.theme.v1'
const ACTIVE_SESSION_KEY = 'shumi.activeSessionId.v1'

export type ThemeMode = 'system' | 'light' | 'dark'

export type HarnessProjectEntry = {
  harness: string
  cwd: string
}

export function loadManualDirs(): string[] {
  try {
    const raw = localStorage.getItem(MANUAL_DIRS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function loadManualProjects(): HarnessProjectEntry[] {
  try {
    const raw = localStorage.getItem(MANUAL_PROJECTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is HarnessProjectEntry =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.harness === 'string' &&
        typeof item.cwd === 'string' &&
        item.harness.trim().length > 0 &&
        item.cwd.trim().length > 0
    )
  } catch {
    return []
  }
}

export function saveManualProjects(projects: HarnessProjectEntry[]): void {
  try {
    localStorage.setItem(MANUAL_PROJECTS_KEY, JSON.stringify(projects))
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSelectedHarness(): string | null {
  try {
    return localStorage.getItem(SELECTED_HARNESS_KEY)
  } catch {
    return null
  }
}

export function saveSelectedHarness(harnessId: string | null): void {
  try {
    if (harnessId) {
      localStorage.setItem(SELECTED_HARNESS_KEY, harnessId)
    } else {
      localStorage.removeItem(SELECTED_HARNESS_KEY)
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadSelectedDir(): string | null {
  try {
    return localStorage.getItem(SELECTED_DIR_KEY)
  } catch {
    return null
  }
}

export function saveSelectedDir(dir: string | null): void {
  try {
    if (dir) {
      localStorage.setItem(SELECTED_DIR_KEY, dir)
    } else {
      localStorage.removeItem(SELECTED_DIR_KEY)
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function loadCollapsedDirs(): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_DIRS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function saveCollapsedDirs(keys: string[]): void {
  try {
    localStorage.setItem(COLLAPSED_DIRS_KEY, JSON.stringify(keys))
  } catch {
    // Ignore storage quota errors
  }
}

export function loadTrackedSessions(): SessionSummary[] {
  try {
    const raw = localStorage.getItem(TRACKED_SESSIONS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is SessionSummary =>
          typeof item === 'object' &&
          item !== null &&
          typeof item.harness === 'string' &&
          typeof item.nativeSessionId === 'string' &&
          typeof item.cwd === 'string'
      )
      .map((item) => ({ ...item, active: false, status: undefined }))
  } catch {
    return []
  }
}

export function saveTrackedSessions(sessions: SessionSummary[]): void {
  try {
    const serializable = sessions.map((s) => ({
      ...s,
      active: false,
      status: undefined
    }))
    localStorage.setItem(TRACKED_SESSIONS_KEY, JSON.stringify(serializable))
  } catch {
    // Ignore storage quota errors
  }
}

export function loadTheme(): ThemeMode {
  try {
    const value = localStorage.getItem(THEME_KEY)
    if (value === 'light' || value === 'dark' || value === 'system') {
      return value
    }
  } catch {
    // Ignore
  }
  return 'system'
}

export function saveTheme(theme: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, theme)
  } catch {
    // Ignore
  }
}

export function loadActiveSessionId(): string | null {
  try {
    return sessionStorage.getItem(ACTIVE_SESSION_KEY)
  } catch {
    return null
  }
}

export function saveActiveSessionId(sessionId: string | null): void {
  try {
    if (sessionId) {
      sessionStorage.setItem(ACTIVE_SESSION_KEY, sessionId)
    } else {
      sessionStorage.removeItem(ACTIVE_SESSION_KEY)
    }
  } catch {
    // Ignore
  }
}
