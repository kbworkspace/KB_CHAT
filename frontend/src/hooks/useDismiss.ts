import { useEffect, useRef } from 'react'
import type React from 'react'

const escapeStack: object[] = []

/**
 * Close on Escape — topmost layer only (Phase 13.1).
 *
 * Capture phase + stopPropagation so a dialog/sheet/menu opened inside a
 * panel consumes Escape itself instead of also letting the panel's own
 * bubble-phase Escape handler close the whole panel (the live Share-profile
 * bug: Escape closed Settings entirely). A shared stack means nested
 * layers close one at a time, innermost (last activated) first.
 * No-op when inactive. Listener always cleaned up.
 */
export function useEscapeKey(onClose: () => void, active = true) {
  const ref = useRef(onClose)
  ref.current = onClose
  useEffect(() => {
    if (!active) return
    const token = {}
    escapeStack.push(token)
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (escapeStack[escapeStack.length - 1] !== token) return
      e.preventDefault()
      e.stopPropagation()
      ref.current()
    }
    window.addEventListener('keydown', handler, true)
    return () => {
      window.removeEventListener('keydown', handler, true)
      const index = escapeStack.indexOf(token)
      if (index >= 0) escapeStack.splice(index, 1)
    }
  }, [active])
}

/** Pure swipe-dismiss math (unit-tested): conservative thresholds so small
 *  accidental movements never dismiss. Velocity-aware for deliberate flicks.
 *  Respects nothing about animation — callers handle motion/reduced-motion.
 */
export function shouldDismissSwipe(dy: number, dtMs: number): boolean {
  if (dy <= 0) return false
  if (dy > 120) return true
  if (dy < 40) return false
  const velocity = dy / Math.max(dtMs, 1) // px per ms
  return velocity > 0.5
}

/** Movement tolerance check for long-press (unit-tested). */
export function exceedsTolerance(
  dx: number,
  dy: number,
  tolerancePx = 10,
): boolean {
  return Math.hypot(dx, dy) > tolerancePx
}

type LongPressOpts = {
  /** ms of steady press before firing (default 500). */
  threshold?: number
  /** px of movement that cancels (default 10). */
  tolerance?: number
  /** Called on fire. Must open the SAME actions as the visible control. */
  onLongPress: () => void
}

/**
 * Long-press entry point for existing menus (no new action model).
 * Pointer Events: works for touch/mouse/pen uniformly.
 * - movement beyond tolerance cancels (scroll-safe)
 * - pointerup/pointercancel/leave before threshold cancels (tap-safe)
 * - after firing, the release click is suppressed via onClickCapture check
 *   (see `consumeSuppressedClick`)
 * - text selection, inputs, links, buttons inside are untouched — attach
 *   only to row-level containers, never to interactive children.
 */
export function useLongPress({ threshold = 500, tolerance = 10, onLongPress }: LongPressOpts) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)
  const cb = useRef(onLongPress)
  cb.current = onLongPress

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    [],
  )

  const clear = () => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    start.current = null
  }

  return {
    /** True right after a long-press fired; cleared on next press start. */
    didFire: () => fired.current,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        // Only primary button / touch contact starts a press.
        if (e.pointerType === 'mouse' && e.button !== 0) return
        fired.current = false
        start.current = { x: e.clientX, y: e.clientY }
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          timer.current = null
          start.current = null
          fired.current = true
          cb.current()
        }, threshold)
      },
      onPointerMove: (e: React.PointerEvent) => {
        if (!start.current) return
        if (
          exceedsTolerance(e.clientX - start.current.x, e.clientY - start.current.y, tolerance)
        ) {
          clear()
        }
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onPointerLeave: clear,
      // Release click after a fired long-press must not also trigger tap.
      onClickCapture: (e: React.SyntheticEvent) => {
        if (fired.current) {
          e.stopPropagation()
          e.preventDefault()
          fired.current = false
        }
      },
      onContextMenu: (e: React.SyntheticEvent) => {
        // Suppress the native callout only when we actually fired.
        if (fired.current) e.preventDefault()
      },
    } as const,
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'audio[controls]',
  'video[controls]',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** Focusable descendants in DOM order, excluding hidden/disabled controls. */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.tabIndex < 0) return false
    if ((el as HTMLButtonElement).disabled) return false
    if (el.closest('[hidden], [aria-hidden="true"]')) return false
    const style = window.getComputedStyle(el)
    return style.display !== 'none' && style.visibility !== 'hidden'
  })
}

const focusTrapStack: object[] = []

/**
 * Modal focus management: move focus inside on open, keep Tab/Shift+Tab
 * within the topmost dialog, and restore focus to the opener on close.
 * Existing autofocus inside the dialog is respected.
 */
export function useFocusTrap(
  containerRef: React.RefObject<HTMLElement | null>,
  active = true,
  initialFocus: 'first' | 'container' | React.RefObject<HTMLElement | null> = 'first',
) {
  useEffect(() => {
    if (!active) return
    const container = containerRef.current
    if (!container) return

    const token = {}
    focusTrapStack.push(token)
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    if (!container.contains(document.activeElement)) {
      const target =
        initialFocus === 'container'
          ? container
          : initialFocus === 'first'
            ? getFocusableElements(container)[0] || container
            : initialFocus.current || getFocusableElements(container)[0] || container
      target.focus({ preventScroll: true })
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      if (focusTrapStack[focusTrapStack.length - 1] !== token) return
      const focusable = getFocusableElements(container)
      if (focusable.length === 0) {
        event.preventDefault()
        container.focus({ preventScroll: true })
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const current = document.activeElement
      if (event.shiftKey && (current === first || !container.contains(current))) {
        event.preventDefault()
        last.focus({ preventScroll: true })
      } else if (!event.shiftKey && (current === last || !container.contains(current))) {
        event.preventDefault()
        first.focus({ preventScroll: true })
      }
    }

    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      const index = focusTrapStack.indexOf(token)
      if (index >= 0) focusTrapStack.splice(index, 1)
      const currentFocus = document.activeElement
      if (
        previouslyFocused &&
        previouslyFocused !== document.body &&
        previouslyFocused.isConnected &&
        !container.contains(previouslyFocused) &&
        (currentFocus === document.body || container.contains(currentFocus))
      ) {
        // focusVisible so the returned-to opener shows its ring even when
        // the dialog was opened/closed with a mouse (Phase 13.1).
        previouslyFocused.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
      }
    }
  }, [active, containerRef, initialFocus])
}
