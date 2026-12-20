import type { KeyboardEvent } from 'react'

/**
 * Move focus within a menu for Arrow/Home/End, scrolling the newly
 * focused item into view inside the menu's own scroll region
 * (block: 'nearest'), so a tall menu never leaves keyboard focus on a
 * clipped item. Works when focus is on the trigger too (current = -1:
 * ArrowDown/Home land on the first item, ArrowUp/End on the last).
 */
export function focusMenuItem(menu: HTMLElement, key: string) {
  const items = Array.from(
    menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  )
  if (!items.length) return
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    key === 'Home'
      ? 0
      : key === 'End'
        ? items.length - 1
        : key === 'ArrowDown'
          ? (current + 1) % items.length
          : (current - 1 + items.length) % items.length
  items[next]?.focus({ preventScroll: true })
  items[next]?.scrollIntoView({ block: 'nearest' })
}

export function handleMenuKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  focusMenuItem(event.currentTarget, event.key)
}
