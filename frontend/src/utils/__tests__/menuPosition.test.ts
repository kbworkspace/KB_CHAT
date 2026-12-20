import { describe, expect, it } from 'vitest'
import { menuPositionForAnchor } from '../menuPosition'

describe('message menu viewport positioning', () => {
  it('opens below a top message and clamps at the left edge', () => {
    expect(menuPositionForAnchor(
      { top: 80, bottom: 124, left: 2, right: 46 },
      { viewportWidth: 975, viewportHeight: 902 },
    )).toMatchObject({ placement: 'below', top: 132, left: 8 })
  })

  it('flips above a bottom message instead of clipping below the viewport', () => {
    const pos = menuPositionForAnchor(
      { top: 820, bottom: 864, left: 760, right: 804 },
      { viewportWidth: 975, viewportHeight: 902, align: 'end' },
    )
    expect(pos.placement).toBe('above')
    expect(pos.top).toBeGreaterThanOrEqual(8)
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(902 - 8)
  })

  it('flips above a mid-screen trigger when more room exists above (1295x809, 13 items)', () => {
    const pos = menuPositionForAnchor(
      { top: 400, bottom: 444, left: 900, right: 944 },
      { viewportWidth: 1295, viewportHeight: 809, menuWidth: 208, preferredHeight: 640, align: 'end' },
    )
    expect(pos.placement).toBe('above')
    expect(pos.top).toBeGreaterThanOrEqual(8)
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(809 - 8)
    // More than the ~8 items the old below-placement showed.
    expect(pos.maxHeight).toBeGreaterThan(352)
  })

  it('never exceeds the viewport on a very short screen', () => {
    const pos = menuPositionForAnchor(
      { top: 60, bottom: 104, left: 10, right: 54 },
      { viewportWidth: 360, viewportHeight: 200, preferredHeight: 640 },
    )
    expect(pos.top).toBeGreaterThanOrEqual(8)
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(200 - 8)
  })

  it('clamps right-edge and narrow viewports with internal scrolling height', () => {
    const pos = menuPositionForAnchor(
      { top: 300, bottom: 344, left: 940, right: 984 },
      { viewportWidth: 975, viewportHeight: 500, align: 'start' },
    )
    expect(pos.left).toBe(975 - 208 - 8)
    expect(pos.top).toBeGreaterThanOrEqual(8)
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(500 - 8)
  })
})
