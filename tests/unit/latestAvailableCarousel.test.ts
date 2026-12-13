import { describe, expect, it } from '@jest/globals'
import {
  getLatestAvailableEndOffset,
  normalizeLatestAvailableScrollLeft,
  shouldLoopLatestAvailableCarousel,
} from '@/lib/latestAvailableCarousel'

describe('Latest Available carousel geometry', () => {
  it('loops only with enough records and a track at least as wide as the viewport', () => {
    expect(shouldLoopLatestAvailableCarousel(1, 1200, 1200)).toBe(false)
    expect(shouldLoopLatestAvailableCarousel(2, 0, 320)).toBe(false)
    expect(shouldLoopLatestAvailableCarousel(2, 319, 320)).toBe(false)
    expect(shouldLoopLatestAvailableCarousel(2, 320, 320)).toBe(true)
    expect(shouldLoopLatestAvailableCarousel(8, 1600, 1200)).toBe(true)
  })

  it('rebases at the exact original sequence boundary, including the seam gap', () => {
    expect(normalizeLatestAvailableScrollLeft(839.5, 840)).toBe(839.5)
    expect(normalizeLatestAvailableScrollLeft(840, 840)).toBe(0)
    expect(normalizeLatestAvailableScrollLeft(840.5, 840)).toBe(0.5)
    expect(normalizeLatestAvailableScrollLeft(100, 0)).toBe(100)
  })

  it('keeps keyboard Home/End navigation inside the real card sequence', () => {
    expect(getLatestAvailableEndOffset(840, 360)).toBe(480)
    expect(getLatestAvailableEndOffset(300, 360)).toBe(0)
  })
})
