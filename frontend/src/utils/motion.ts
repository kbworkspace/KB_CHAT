/**
 * Phase 14 — shared motion + gesture primitives.
 * Transform/opacity only, interruptible, reduced-motion aware.
 * No gesture here is the only way to do anything: every caller keeps a
 * visible button / keyboard alternative with the same action.
 */

export const MOTION = {
  instant: 90,
  fast: 160,
  base: 240,
  slow: 360,
  spring: 'cubic-bezier(0.22, 1.18, 0.36, 1)',
  out: 'cubic-bezier(0.22, 1, 0.36, 1)',
  inOut: 'cubic-bezier(0.65, 0, 0.35, 1)',
} as const

function localBool(key: string): boolean | null {
  try {
    const raw = localStorage.getItem(`kb_setting_${key}`)
    return raw == null ? null : JSON.parse(raw) === true
  } catch {
    return null
  }
}

/** OS preference OR the in-app device-only Reduce motion setting. */
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true') return true
  if (localBool('reduce_motion')) return true
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  } catch {
    return false
  }
}

/**
 * Short haptic tick for a completed gesture threshold.
 * Only ever called from a user-gesture handler, and only when the
 * existing Vibration setting is on (default on, device-only).
 */
export function hapticTick(ms = 10): void {
  try {
    if (localBool('vibrate_enabled') === false) return
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(ms)
  } catch {}
}

/** Rubber-band resistance past a limit (iOS-style): movement keeps
 *  following the finger but with diminishing travel. */
export function rubberBand(offset: number, limit = 88): number {
  if (offset <= 0) return offset * 0.35
  if (offset <= limit) return offset
  return limit + (offset - limit) * 0.35
}

export interface SwipeDecision {
  /** Visual offset to render while dragging (rubber-banded). */
  offset: number
  /** 0..1 progress toward the reply threshold (drives icon reveal). */
  progress: number
  /** True when releasing now should trigger the action. */
  commit: boolean
}

/** Swipe-right-to-reply math: horizontal intent required so vertical
 *  scrolling never replies; velocity lets a short flick commit. */
export function swipeReplyDecision(dx: number, dy: number, dtMs = 999): SwipeDecision {
  const horizontal = dx > 8 && Math.abs(dx) > Math.abs(dy) * 1.4
  if (!horizontal) return { offset: 0, progress: 0, commit: false }
  const velocity = dx / Math.max(dtMs, 1)
  const commit = dx >= 56 || (dx >= 34 && velocity > 0.45)
  return {
    offset: rubberBand(dx),
    progress: Math.min(1, dx / 56),
    commit,
  }
}

/** Drag-down sheet dismissal: distance OR flick velocity, never tiny drags. */
export function sheetDragDecision(dy: number, dtMs: number): { offset: number; commit: boolean } {
  if (dy <= 0) return { offset: rubberBand(dy, 24), commit: false }
  const velocity = dy / Math.max(dtMs, 1)
  return { offset: dy, commit: dy > 120 || (dy >= 44 && velocity > 0.5) }
}

/** Horizontal page swipe (status/lightbox): intent + threshold/velocity. */
export function pageSwipeDecision(
  dx: number,
  dy: number,
  dtMs = 999,
): 'next' | 'prev' | null {
  if (Math.abs(dx) < 44 || Math.abs(dx) < Math.abs(dy) * 1.4) return null
  const velocity = Math.abs(dx) / Math.max(dtMs, 1)
  if (Math.abs(dx) < 64 && velocity <= 0.4) return null
  return dx < 0 ? 'next' : 'prev'
}

/**
 * View Transitions progressive enhancement for section navigation.
 * Falls back to an instant update when unsupported or reduced motion.
 * The update callback always runs exactly once, synchronously enough
 * for React state + router navigation.
 */
export function withViewTransition(update: () => void): void {
  try {
    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => unknown
    }
    if (prefersReducedMotion() || typeof doc.startViewTransition !== 'function') {
      update()
      return
    }
    doc.startViewTransition(update)
  } catch {
    update()
  }
}
