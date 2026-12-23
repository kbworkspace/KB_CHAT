import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { useEscapeKey } from '../hooks/useDismiss'
import { focusMenuItem } from '../utils/menuKeyboard'
import { menuPositionForAnchor, type MenuPosition } from '../utils/menuPosition'

/**
 * Shared header/list menu (Phase 14.2).
 *
 * The conversation-header menu used to be absolutely positioned under its
 * trigger with only a `100dvh - 24px` cap, so the cap ignored the menu's
 * own top offset and the bottom edge (last item's padding) ran past the
 * viewport with no internal scroll. This menu instead portals to body,
 * positions fixed from the trigger rect, and caps height to the space
 * actually available on the chosen side — i.e. at most
 * `calc(100dvh - top - 12px)` below the trigger — scrolling internally
 * with the visible thin scrollbar from Phase 14.1.
 *
 * Dismissal contract (shared with dialogs/sheets): Escape is capture-phase
 * topmost-only via useEscapeKey, so the first Escape closes this menu —
 * never the conversation/panel beneath — regardless of where focus is,
 * and focus returns visibly to the trigger. Arrow/Home/End move focus and
 * scroll the item into view inside the menu; Tab closes and returns focus.
 * Keyboard-opened menus focus the first item (callers pass
 * `autoFocusFirst` when the trigger click came from the keyboard).
 */
export function AnchoredMenu({
  open,
  anchorRef,
  boundsRef,
  onClose,
  ariaLabel,
  menuWidth = 208,
  preferredHeight = 640,
  align = 'end',
  autoFocusFirst = false,
  className = '',
  children,
}: {
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  /**
   * Optional row/container whose top/bottom bound vertical placement
   * (Phase 15.2). The conversation-row Actions button sits centred in
   * its row, so anchoring to the button put an above-placement menu's
   * bottom edge over the row's timestamp. With bounds, above means
   * bottom <= row top - gap and below means top >= row bottom + gap;
   * horizontal alignment and focus return still use the trigger.
   */
  boundsRef?: RefObject<HTMLElement | null>
  onClose: () => void
  ariaLabel: string
  menuWidth?: number
  preferredHeight?: number
  align?: 'start' | 'end'
  autoFocusFirst?: boolean
  className?: string
  children: ReactNode
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<MenuPosition | null>(null)
  // Actual rendered content height, measured after first paint. Without
  // it, an above-placement menu was positioned using the (taller)
  // preferredHeight cap, so its bottom edge floated detached above the
  // trigger, over earlier rows (Phase 15.1 row-menu bug).
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null)

  const place = useCallback(() => {
    const rect = anchorRef.current?.getBoundingClientRect()
    if (!rect || typeof window === 'undefined') return
    const bounds = boundsRef?.current?.getBoundingClientRect()
    const anchor = bounds
      ? { top: bounds.top, bottom: bounds.bottom, left: rect.left, right: rect.right }
      : rect
    const next = menuPositionForAnchor(anchor, {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      menuWidth,
      preferredHeight: measuredHeight ?? preferredHeight,
      gap: 8,
      margin: 12,
      align,
    })
    setPos((prev) =>
      prev &&
      prev.top === next.top &&
      prev.left === next.left &&
      prev.maxHeight === next.maxHeight &&
      prev.placement === next.placement
        ? prev
        : next,
    )
  }, [anchorRef, boundsRef, menuWidth, preferredHeight, measuredHeight, align])

  // Position before paint so the menu never flashes at a stale/clipped
  // spot, then keep it glued to the trigger on resize/scroll. Scrolls
  // inside the menu itself are its own internal scrolling — ignore them
  // so wheel/keyboard scrolling is never fought by repositioning.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null)
      setMeasuredHeight((prev) => (prev === null ? prev : null))
      return
    }
    place()
    // Recompute from the trigger's live rect once layout settles (row
    // enter animation, pull indicator, font swap can move the trigger
    // between the click and first paint).
    const raf = requestAnimationFrame(() => place())
    const onScroll = (event: Event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      place()
    }
    window.addEventListener('resize', place)
    window.addEventListener('scroll', onScroll, true)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', onScroll, true)
      window.visualViewport?.removeEventListener('resize', place)
      window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [open, place])

  // Measure the real content height and re-place adjacent to the
  // trigger (flip/clamp math in menuPositionForAnchor). scrollHeight is
  // the uncapped content height; cap it at preferredHeight so tall
  // menus still scroll internally instead of growing past the viewport.
  useLayoutEffect(() => {
    if (!open || !pos || !menuRef.current) return
    const next = Math.min(menuRef.current.scrollHeight, preferredHeight)
    if (next > 0 && next !== measuredHeight) setMeasuredHeight(next)
  }, [open, pos, preferredHeight, measuredHeight])

  const closeAndRestoreFocus = useCallback(() => {
    onClose()
    // focusVisible so the ring shows even after a mouse-opened menu;
    // preventScroll so returning focus never jumps the page/list.
    requestAnimationFrame(() => {
      anchorRef.current?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    })
  }, [anchorRef, onClose])

  // Capture-phase, topmost-only: first Escape closes this menu even when
  // focus is still on the trigger (the conversation-list bug, where a
  // bubble-phase listener let the shell consume the first Escape).
  useEscapeKey(closeAndRestoreFocus, open)

  useEffect(() => {
    if (!open) return
    if (autoFocusFirst) {
      requestAnimationFrame(() => {
        menuRef.current
          ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
          ?.focus({ preventScroll: true })
      })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const menu = menuRef.current
      if (!menu) return
      const focusInside = menu.contains(document.activeElement)
      const focusOnTrigger = document.activeElement === anchorRef.current
      if (!focusInside && !focusOnTrigger) return
      if (event.key === 'Tab') {
        event.preventDefault()
        event.stopPropagation()
        closeAndRestoreFocus()
        return
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        focusMenuItem(menu, event.key)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, autoFocusFirst, anchorRef, closeAndRestoreFocus])

  if (!open) return null

  return createPortal(
    <>
      {/* Above the boot splash (z-9999, Phase 15.3): a menu opened during
          the splash window must be visible, never hidden underneath it. */}
      <div className="fixed inset-0 z-[10000]" aria-hidden="true" onClick={() => onClose()} />
      <div
        ref={menuRef}
        role="menu"
        data-placement={pos?.placement}
        aria-label={ariaLabel}
        className={`anchored-menu fixed z-[10001] rounded-xl border border-border kryzen-menu-popover py-1 text-sm shadow-2xl ${className}`}
        style={
          pos
            ? {
                top: pos.top,
                left: pos.left,
                width: menuWidth,
                // Never past the viewport bottom: the pixel cap from the
                // anchor math, expressed against dvh so a browser-chrome
                // resize cannot push the bottom edge off-screen either.
                maxHeight: `min(${pos.maxHeight}px, calc(100dvh - ${pos.top}px - 12px - env(safe-area-inset-bottom, 0px)))`,
              }
            : { top: 12, left: 12, width: menuWidth, visibility: 'hidden' as const }
        }
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </>,
    document.body,
  )
}
