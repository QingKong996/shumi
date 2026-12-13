export type ScrollGeometry = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export const BOTTOM_THRESHOLD_PX = 48
export const FOLLOW_REARM_PX = 4

const KEYS_AWAY_FROM_END = new Set(['PageUp', 'Home', 'ArrowUp'])
const KEYS_TOWARD_END = new Set(['PageDown', 'End', 'ArrowDown'])

export type ReaderGesture =
  | { kind: 'wheel'; deltaY: number; zoom: boolean }
  | { kind: 'touch-drag' }
  | { kind: 'scrollbar-press' }
  | { kind: 'key'; key: string; shift?: boolean }

export function geometryOf(el: HTMLElement): ScrollGeometry {
  return {
    scrollTop: el.scrollTop,
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight
  }
}

export function distanceFromBottom(geometry: ScrollGeometry): number {
  return Math.max(0, geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop)
}

export function isNearBottom(geometry: ScrollGeometry, threshold = BOTTOM_THRESHOLD_PX): boolean {
  return distanceFromBottom(geometry) <= threshold
}

export function shouldShowJumpToLatest(
  following: boolean,
  geometry: ScrollGeometry,
  threshold = BOTTOM_THRESHOLD_PX
): boolean {
  if (following) return false
  return distanceFromBottom(geometry) > threshold
}

export function nextFollowingEnd(input: {
  following: boolean
  programmatic: boolean
  geometry: ScrollGeometry
  previousDistanceFromEnd: number
}): boolean {
  if (input.following || input.programmatic) {
    return input.following
  }
  if (distanceFromBottom(input.geometry) > input.previousDistanceFromEnd) {
    return false
  }
  return isNearBottom(input.geometry, FOLLOW_REARM_PX)
}

export function readerGestureLeavesEnd(gesture: ReaderGesture, geometry: ScrollGeometry): boolean {
  const contentAbove = geometry.scrollTop > 0
  const awayFromEnd = !isNearBottom(geometry, FOLLOW_REARM_PX)
  switch (gesture.kind) {
    case 'wheel':
      return !gesture.zoom && gesture.deltaY < 0 && contentAbove
    case 'scrollbar-press':
      return contentAbove
    case 'touch-drag':
      return awayFromEnd
    case 'key': {
      if (gesture.key === ' ') {
        return gesture.shift ? contentAbove : awayFromEnd
      }
      if (KEYS_AWAY_FROM_END.has(gesture.key)) return contentAbove
      if (KEYS_TOWARD_END.has(gesture.key)) return awayFromEnd
      return false
    }
  }
}
