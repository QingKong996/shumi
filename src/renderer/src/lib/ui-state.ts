export type RightSidebarTab = 'sessions'

export type UiState = {
  leftSidebarWidth: number
  rightSidebarWidth: number
  rightSidebarOpen: boolean
  rightSidebarTab: RightSidebarTab
  expandedProjectIds: string[]
}

export const LEFT_SIDEBAR_DEFAULT_WIDTH = 180
export const LEFT_SIDEBAR_MIN_WIDTH = 168
export const LEFT_SIDEBAR_MAX_WIDTH = 360

export const RIGHT_SIDEBAR_DEFAULT_WIDTH = 280
export const RIGHT_SIDEBAR_MIN_WIDTH = 220
export const RIGHT_SIDEBAR_MAX_SIZE = '65%'

const UI_STATE_STORAGE_KEY = 'shumi:ui-state:v1'
const LEGACY_LEFT_SIDEBAR_WIDTH_KEY = 'shumi:sidebar-width:v2'
const LEGACY_RIGHT_SIDEBAR_WIDTH_KEY = 'shumi:right-sidebar-width:v1'
const LEGACY_RIGHT_SIDEBAR_OPEN_KEY = 'shumi:right-sidebar-open:v1'

export function clampLeftSidebarWidth(width: number): number {
  return clampWidth(
    width,
    LEFT_SIDEBAR_DEFAULT_WIDTH,
    LEFT_SIDEBAR_MIN_WIDTH,
    LEFT_SIDEBAR_MAX_WIDTH
  )
}

export function clampRightSidebarWidth(width: number): number {
  return clampWidth(width, RIGHT_SIDEBAR_DEFAULT_WIDTH, RIGHT_SIDEBAR_MIN_WIDTH)
}

export function loadUiState(): UiState {
  try {
    const stored = window.localStorage.getItem(UI_STATE_STORAGE_KEY)

    if (!stored) {
      return loadLegacyUiState()
    }

    const parsed: unknown = JSON.parse(stored)

    if (!isRecord(parsed)) {
      return defaultUiState()
    }

    return {
      leftSidebarWidth: clampLeftSidebarWidth(readNumber(parsed.leftSidebarWidth)),
      rightSidebarWidth: clampRightSidebarWidth(readNumber(parsed.rightSidebarWidth)),
      rightSidebarOpen:
        typeof parsed.rightSidebarOpen === 'boolean' ? parsed.rightSidebarOpen : true,
      rightSidebarTab: parseRightSidebarTab(parsed.rightSidebarTab),
      expandedProjectIds: parseStringList(parsed.expandedProjectIds)
    }
  } catch {
    return defaultUiState()
  }
}

export function saveUiState(state: UiState): void {
  try {
    window.localStorage.setItem(UI_STATE_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage write errors when localStorage is unavailable.
  }
}

function loadLegacyUiState(): UiState {
  try {
    const legacyLeft = Number(window.localStorage.getItem(LEGACY_LEFT_SIDEBAR_WIDTH_KEY))
    const legacyRight = Number(window.localStorage.getItem(LEGACY_RIGHT_SIDEBAR_WIDTH_KEY))
    const legacyOpen = window.localStorage.getItem(LEGACY_RIGHT_SIDEBAR_OPEN_KEY)

    return {
      leftSidebarWidth: clampLeftSidebarWidth(legacyLeft),
      rightSidebarWidth: clampRightSidebarWidth(legacyRight),
      rightSidebarOpen: legacyOpen !== 'false',
      rightSidebarTab: 'sessions',
      expandedProjectIds: []
    }
  } catch {
    return defaultUiState()
  }
}

function defaultUiState(): UiState {
  return {
    leftSidebarWidth: LEFT_SIDEBAR_DEFAULT_WIDTH,
    rightSidebarWidth: RIGHT_SIDEBAR_DEFAULT_WIDTH,
    rightSidebarOpen: true,
    rightSidebarTab: 'sessions',
    expandedProjectIds: []
  }
}

function clampWidth(value: number, fallback: number, min: number, max?: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return fallback
  }

  const rounded = Math.max(Math.round(value), min)
  return max === undefined ? rounded : Math.min(rounded, max)
}

function parseRightSidebarTab(value: unknown): RightSidebarTab {
  return value === 'sessions' ? value : 'sessions'
}

function parseStringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }

  return [
    ...new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0))
  ]
}

function readNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number.NaN
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
