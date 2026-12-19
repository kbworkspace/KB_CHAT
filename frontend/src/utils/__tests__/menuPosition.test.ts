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
