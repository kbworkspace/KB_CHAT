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

/* Phase 15 — advanced gesture math. Every helper is pure and unit-tested;
   callers keep visible button/keyboard alternatives for the same action. */

/** Conversation-row swipe reveal: right reveals Pin/Mute (128px), left
 *  reveals Archive (72px). Rubber-banded past the reveal width; a full
 *  swipe NEVER fires an action by itself — the revealed button must be
 *  tapped, so nothing destructive or surprising happens on release. */
export const ROW_REVEAL_LEFT = 128
export const ROW_REVEAL_RIGHT = 72
export function rowSwipeDecision(
  dx: number,
  dy: number,
  dtMs = 999,
  openOffset = 0,
): { offset: number; snap: number; horizontal: boolean } {
  const total = openOffset + dx
  const horizontal = Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2
  if (!horizontal && openOffset === 0) return { offset: 0, snap: 0, horizontal: false }
  const offset =
    total > ROW_REVEAL_LEFT
      ? ROW_REVEAL_LEFT + (total - ROW_REVEAL_LEFT) * 0.3
      : total < -ROW_REVEAL_RIGHT
        ? -ROW_REVEAL_RIGHT + (total + ROW_REVEAL_RIGHT) * 0.3
        : total
  const velocity = dx / Math.max(dtMs, 1)
  let snap = 0
  if (total > 48 || (total > 24 && velocity > 0.45)) snap = ROW_REVEAL_LEFT
  else if (total < -36 || (total < -18 && velocity < -0.45)) snap = -ROW_REVEAL_RIGHT
  return { offset, snap, horizontal: true }
}

/** Message swipe-left opens the quick-reaction bar (swipe-right replies).
 *  Same horizontal-intent guard so scrolling never triggers it. */
export function swipeReactDecision(dx: number, dy: number, dtMs = 999): SwipeDecision {
  const horizontal = dx < -8 && Math.abs(dx) > Math.abs(dy) * 1.4
  if (!horizontal) return { offset: 0, progress: 0, commit: false }
  const velocity = Math.abs(dx) / Math.max(dtMs, 1)
  const commit = dx <= -56 || (dx <= -34 && velocity > 0.45)
  return {
    offset: -rubberBand(Math.abs(dx)),
    progress: Math.min(1, Math.abs(dx) / 56),
    commit,
  }
}

/** Pull-to-refresh: only from scrollTop 0, downward intent, threshold or
 *  flick. Offset is rubber-banded so the indicator springs back. */
export function pullRefreshDecision(
  dy: number,
  dx: number,
  dtMs = 999,
): { offset: number; progress: number; commit: boolean } {
  if (dy <= 0 || Math.abs(dy) < Math.abs(dx) * 1.2) {
    return { offset: 0, progress: 0, commit: false }
  }
  const velocity = dy / Math.max(dtMs, 1)
  return {
    offset: rubberBand(dy, 72),
    progress: Math.min(1, dy / 72),
    commit: dy >= 72 || (dy >= 44 && velocity > 0.5),
  }
}

/** Swipe between tabs/sections: returns the next index (clamped, never
 *  wraps past the ends so a stray swipe cannot jump Chats -> AI). */
export function tabSwipeIndex(
  dx: number,
  dy: number,
  dtMs: number,
  index: number,
  count: number,
): number {
  const page = pageSwipeDecision(dx, dy, dtMs)
  if (!page || count < 2) return index
  const next = index + (page === 'next' ? 1 : -1)
  return Math.min(count - 1, Math.max(0, next))
}

/** Pointer handlers for tab/section swipe surfaces. Buttons remain the
 *  primary control; this only adds left/right swipe on the tab strip. */
export function swipeTabHandlers(
  index: number,
  count: number,
  onChange: (index: number) => void,
) {
  let start: { x: number; y: number; t: number } | null = null
  return {
    onPointerDown: (e: { clientX: number; clientY: number }) => {
      start = { x: e.clientX, y: e.clientY, t: performance.now() }
    },
    onPointerUp: (e: { clientX: number; clientY: number }) => {
      if (!start) return
      const next = tabSwipeIndex(e.clientX - start.x, e.clientY - start.y, performance.now() - start.t, index, count)
      start = null
      if (next !== index) {
        hapticTick(8)
        onChange(next)
      }
    },
    onPointerCancel: () => {
      start = null
    },
  }
}

/** Bottom-sheet snap points: drag up expands, drag down from full
 *  collapses to half, a long/flick drag down from half dismisses. */
export function sheetSnapDecision(
  dy: number,
  dtMs: number,
  snap: 'half' | 'full',
): 'half' | 'full' | 'close' {
  const velocity = dy / Math.max(dtMs, 1)
  if (dy < -56 || (dy < -28 && velocity < -0.5)) return 'full'
  if (snap === 'full') {
    if (dy > 160 || (dy > 72 && velocity > 0.65)) return 'close'
    if (dy > 56 || (dy > 28 && velocity > 0.5)) return 'half'
    return 'full'
  }
  if (dy > 120 || (dy >= 44 && velocity > 0.5)) return 'close'
  return 'half'
}

/** Toast swipe-to-dismiss: horizontal intent + distance/velocity. */
export function toastSwipeDecision(dx: number, dy: number, dtMs = 999): boolean {
  if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) {
    const velocity = Math.abs(dx) / Math.max(dtMs, 1)
    return Math.abs(dx) >= 36 && velocity > 0.55 && Math.abs(dx) > Math.abs(dy) * 1.4
  }
  return true
}

/** Voice hold gesture: slide left arms cancel, slide up locks hands-free.
 *  Neither fires until release (cancel) or the lock threshold (lock). */
export function voiceHoldDecision(dx: number, dy: number): 'cancel-armed' | 'lock' | 'hold' {
  if (dy < -64 && Math.abs(dy) > Math.abs(dx)) return 'lock'
  if (dx < -72 && Math.abs(dx) > Math.abs(dy)) return 'cancel-armed'
  return 'hold'
}

/** Panel-header edge swipe back: start near the panel's left edge (not
 *  the OS screen edge) and swipe right. Buttons/Escape remain primary. */
export function edgeSwipeBackDecision(
  startX: number,
  dx: number,
  dy: number,
  dtMs = 999,
): boolean {
  if (startX < 8 || startX > 56) return false
  if (dx < 64 || Math.abs(dx) < Math.abs(dy) * 1.4) {
    const velocity = dx / Math.max(dtMs, 1)
    return dx >= 40 && velocity > 0.5 && Math.abs(dx) > Math.abs(dy) * 1.4
  }
  return true
}

/** Pinch to change chat font size: spread grows, pinch shrinks, one step
 *  per gesture (settings buttons remain the precise control). */
export function pinchFontStep(scale: number): -1 | 0 | 1 {
  if (scale >= 1.25) return 1
  if (scale <= 0.8) return -1
  return 0
}

/** Lightbox pan clamp: at zoom z the image may pan (z-1)/2 of the
 *  viewport each way; at zoom 1 pan is always zero (swipe navigates). */
export function clampPan(
  pan: { x: number; y: number },
  zoom: number,
  viewport: { width: number; height: number },
): { x: number; y: number } {
  if (zoom <= 1) return { x: 0, y: 0 }
  const maxX = ((zoom - 1) * viewport.width) / 2
  const maxY = ((zoom - 1) * viewport.height) / 2
  return {
    x: Math.min(maxX, Math.max(-maxX, pan.x)),
    y: Math.min(maxY, Math.max(-maxY, pan.y)),
  }
}

/** Capped stagger delay for list entrances (first 8 rows only). */
export function staggerDelayMs(index: number): number {
  return Math.min(Math.max(index, 0), 8) * 24
}

/** Scroll-driven header shrink progress 0..1 over the first 96px. */
export function headerShrinkProgress(scrollTop: number): number {
  return Math.min(1, Math.max(0, scrollTop / 96))
}
