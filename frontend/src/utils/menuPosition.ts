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
  const placement =
    availableBelow >= Math.min(preferredHeight, 220) || availableBelow >= availableAbove
      ? 'below'
      : 'above'
  const available = placement === 'below' ? availableBelow : availableAbove
  const maxHeight = Math.max(120, Math.min(preferredHeight, available))
  const top =
    placement === 'below'
      ? clamp(anchor.bottom + gap, margin, options.viewportHeight - margin - 44)
      : clamp(anchor.top - gap - maxHeight, margin, options.viewportHeight - margin - 44)
  const desiredLeft = options.align === 'end' ? anchor.right - menuWidth : anchor.left
  const left = clamp(desiredLeft, margin, options.viewportWidth - menuWidth - margin)
  return { top, left, maxHeight, placement }
}
