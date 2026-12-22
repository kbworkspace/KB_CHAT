export interface MenuAnchorRect {
  top: number
  bottom: number
  left: number
  right: number
}

export interface MenuPosition {
  top: number
  left: number
  maxHeight: number
  placement: 'below' | 'above'
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max))

/**
 * Position a fixed menu inside the viewport. Prefer below the trigger,
 * flip above when there is more room there, clamp horizontally for
 * left/right-edge bubbles, and cap height so the menu scrolls internally
 * instead of extending past the top/bottom of the screen.
 */
export function menuPositionForAnchor(
  anchor: MenuAnchorRect,
  options: {
    viewportWidth: number
    viewportHeight: number
    menuWidth?: number
    preferredHeight?: number
    gap?: number
    margin?: number
    align?: 'start' | 'end'
  },
): MenuPosition {
  const menuWidth = options.menuWidth ?? 208
  const preferredHeight = options.preferredHeight ?? 420
  const gap = options.gap ?? 8
  const margin = options.margin ?? 8
  const availableBelow = options.viewportHeight - anchor.bottom - gap - margin
  const availableAbove = anchor.top - gap - margin
  // Flip to whichever side shows more of the menu. The old rule stayed
  // below whenever 220px fit, so a mid-screen 13-item menu showed only
  // ~8 items even though more room existed above the trigger.
  const fitsBelow = availableBelow >= Math.min(preferredHeight, options.viewportHeight - margin * 2)
  const placement = fitsBelow || availableBelow >= availableAbove ? 'below' : 'above'
  const available = placement === 'below' ? availableBelow : availableAbove
  const maxHeight = Math.max(
    44,
    Math.min(preferredHeight, available, options.viewportHeight - margin * 2),
  )
  const top =
    placement === 'below'
      ? clamp(anchor.bottom + gap, margin, options.viewportHeight - margin - maxHeight)
      : clamp(anchor.top - gap - maxHeight, margin, options.viewportHeight - margin - maxHeight)
  const desiredLeft = options.align === 'end' ? anchor.right - menuWidth : anchor.left
  let left = clamp(desiredLeft, margin, options.viewportWidth - menuWidth - margin)
  // Pathological short viewport: neither side can keep the gap even at
  // minimum menu height, so the clamped top would overlap the anchor
  // row. Shift left of the anchor instead (still viewport-contained)
  // rather than covering the row/timestamp (Phase 15.2).
  if (available < 44) {
    const shifted = anchor.left - menuWidth - gap
    if (shifted >= margin) left = shifted
  }
  return { top, left, maxHeight, placement }
}
