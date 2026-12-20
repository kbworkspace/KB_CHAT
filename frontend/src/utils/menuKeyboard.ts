import type { KeyboardEvent } from 'react'

/**
 * Arrow/Home/End navigation for menus. The newly focused item is scrolled
 * into view inside the menu's own scroll region (block: 'nearest'), so a
 * tall menu never leaves keyboard focus on a clipped item.
 */
export function handleMenuKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  )
  if (!items.length) return
  event.preventDefault()
  const current = items.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : event.key === 'ArrowDown'
          ? (current + 1) % items.length
          : (current - 1 + items.length) % items.length
  items[next]?.focus({ preventScroll: true })
  items[next]?.scrollIntoView({ block: 'nearest' })
}
