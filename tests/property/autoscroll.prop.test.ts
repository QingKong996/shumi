import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  BOTTOM_THRESHOLD_PX,
  distanceFromBottom,
  FOLLOW_REARM_PX,
  isNearBottom,
  nextFollowingEnd,
  readerGestureLeavesEnd,
  shouldShowJumpToLatest,
  type ScrollGeometry
} from '../../src/web/lib/autoscroll'

const geometryArb: fc.Arbitrary<ScrollGeometry> = fc
  .record({
    clientHeight: fc.integer({ min: 100, max: 1200 }),
    overflow: fc.integer({ min: 0, max: 4000 })
  })
  .chain(({ clientHeight, overflow }) =>
    fc.integer({ min: 0, max: overflow }).map((scrollTop) => ({
      scrollTop,
      clientHeight,
      scrollHeight: clientHeight + overflow
    }))
  )

describe('Autoscroll state machine properties (fast-check)', () => {
  it('distanceFromBottom is non-negative and matches isNearBottom / shouldShowJumpToLatest boundaries', () => {
    fc.assert(
      fc.property(geometryArb, fc.boolean(), (geometry, following) => {
        const dist = distanceFromBottom(geometry)
        expect(dist).toBeGreaterThanOrEqual(0)
        if (geometry.scrollHeight <= geometry.clientHeight) {
          expect(dist).toBe(0)
        }
        expect(isNearBottom(geometry)).toBe(dist <= BOTTOM_THRESHOLD_PX)
        expect(shouldShowJumpToLatest(following, geometry)).toBe(
          !following && dist > BOTTOM_THRESHOLD_PX
        )
      })
    )
  })

  it('zoom wheel, downward wheel, and unknown keys never break tail following', () => {
    fc.assert(
      fc.property(
        geometryArb,
        fc.integer({ min: -500, max: 500 }),
        fc.boolean(),
        (geometry, deltaY, zoom) => {
          const leaves = readerGestureLeavesEnd({ kind: 'wheel', deltaY, zoom }, geometry)
          expect(leaves).toBe(!zoom && deltaY < 0 && geometry.scrollTop > 0)
          expect(readerGestureLeavesEnd({ kind: 'key', key: 'a' }, geometry)).toBe(false)
          expect(readerGestureLeavesEnd({ kind: 'scrollbar-press' }, geometry)).toBe(
            geometry.scrollTop > 0
          )
          expect(readerGestureLeavesEnd({ kind: 'touch-drag' }, geometry)).toBe(
            distanceFromBottom(geometry) > FOLLOW_REARM_PX
          )
        }
      )
    )
  })

  it('nextFollowingEnd preserves following on programmatic scrolls and only re-arms when moving down to bottom', () => {
    fc.assert(
      fc.property(
        geometryArb,
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 4000 }),
        (geometry, following, programmatic, previousDistanceFromEnd) => {
          const next = nextFollowingEnd({
            following,
            programmatic,
            geometry,
            previousDistanceFromEnd
          })
          if (following || programmatic) {
            expect(next).toBe(following)
          } else {
            const dist = distanceFromBottom(geometry)
            expect(next).toBe(dist <= previousDistanceFromEnd && dist <= FOLLOW_REARM_PX)
          }
        }
      )
    )
  })
})
