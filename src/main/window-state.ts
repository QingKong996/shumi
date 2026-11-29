import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type WindowState = {
  x?: number
  y?: number
  width: number
  height: number
  maximized: boolean
}

const DEFAULT_WIDTH = 900
const DEFAULT_HEIGHT = 670
const MIN_WIDTH = 640
const MIN_HEIGHT = 480
const SAVE_DEBOUNCE_MS = 250

function windowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json')
}

export function loadWindowState(): WindowState {
  try {
    const raw = readFileSync(windowStatePath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)

    if (!isRecord(parsed)) {
      return defaultWindowState()
    }

    const width = readFiniteNumber(parsed.width)
    const height = readFiniteNumber(parsed.height)

    if (width === undefined || height === undefined || width < MIN_WIDTH || height < MIN_HEIGHT) {
      return defaultWindowState()
    }

    const x = readFiniteNumber(parsed.x)
    const y = readFiniteNumber(parsed.y)
    const maximized = parsed.maximized === true

    if (x !== undefined && y !== undefined && isVisibleOnAnyDisplay({ x, y, width, height })) {
      return { x, y, width, height, maximized }
    }

    return { width, height, maximized }
  } catch {
    return defaultWindowState()
  }
}

export function attachWindowStatePersistence(
  window: BrowserWindow,
  initialState: WindowState
): void {
  let state: WindowState = { ...initialState }
  let timer: ReturnType<typeof setTimeout> | null = null

  const capture = (): void => {
    if (window.isDestroyed()) {
      return
    }

    const maximized = window.isMaximized()
    const bounds = maximized ? window.getNormalBounds() : window.getBounds()

    state = {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(bounds.width, MIN_WIDTH),
      height: Math.max(bounds.height, MIN_HEIGHT),
      maximized
    }
  }

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }

    saveWindowState(state)
  }

  const scheduleSave = (): void => {
    capture()

    if (timer) {
      clearTimeout(timer)
    }

    timer = setTimeout(() => {
      timer = null
      saveWindowState(state)
    }, SAVE_DEBOUNCE_MS)
  }

  window.on('resize', scheduleSave)
  window.on('move', scheduleSave)
  window.on('maximize', () => {
    capture()
    flush()
  })
  window.on('unmaximize', () => {
    capture()
    flush()
  })
  window.on('close', () => {
    capture()
    flush()
  })
}

function defaultWindowState(): WindowState {
  return {
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    maximized: false
  }
}

function saveWindowState(state: WindowState): void {
  try {
    const filePath = windowStatePath()
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(state), 'utf8')
  } catch {
    // Ignore storage write errors when userData is unavailable.
  }
}

function isVisibleOnAnyDisplay(bounds: Rectangle): boolean {
  const displays = screen.getAllDisplays()

  return displays.some(({ workArea }) => {
    const overlapX =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) -
      Math.max(bounds.x, workArea.x)
    const overlapY =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y)

    return overlapX >= 100 && overlapY >= 60
  })
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
