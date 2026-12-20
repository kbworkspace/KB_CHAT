import { useRef, type ReactNode } from 'react'
import { useLongPress } from '../hooks/useDismiss'
import { hapticTick, pageSwipeDecision } from '../utils/motion'

/**
 * Phase 15 card gestures: long-press and horizontal swipe-commit on cards
 * whose tap already opens them. Every gesture maps to an existing visible
 * action (open, follow, mute, groups) — nothing destructive, and the
 * release click after a long-press/swipe is suppressed so the card does
 * not also open by accident.
 */
export function LongPressable({
  onLongPress,
  onSwipeLeft,
  onSwipeRight,
  children,
  className,
}: {
  onLongPress?: () => void
  onSwipeLeft?: () => void
  onSwipeRight?: () => void
  children: ReactNode
  className?: string
}) {
  const { handlers } = useLongPress({
    onLongPress: () => {
      hapticTick(12)
      onLongPress?.()
    },
  })
  const start = useRef<{ x: number; y: number; t: number } | null>(null)
  const swiped = useRef(false)
  return (
    <div
      className={className}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={(e) => {
        handlers.onPointerDown(e)
        if ((e.target as HTMLElement).closest('button') && e.pointerType === 'mouse') return
        start.current = { x: e.clientX, y: e.clientY, t: performance.now() }
        swiped.current = false
      }}
      onPointerMove={handlers.onPointerMove}
      onPointerUp={(e) => {
        handlers.onPointerUp()
        const s = start.current
        start.current = null
        if (!s) return
        const page = pageSwipeDecision(e.clientX - s.x, e.clientY - s.y, performance.now() - s.t)
        if (page === 'next' && onSwipeLeft) {
          swiped.current = true
          hapticTick(10)
          onSwipeLeft()
        } else if (page === 'prev' && onSwipeRight) {
          swiped.current = true
          hapticTick(10)
          onSwipeRight()
        }
      }}
      onPointerCancel={() => {
        handlers.onPointerCancel()
        start.current = null
      }}
      onPointerLeave={handlers.onPointerLeave}
      onClickCapture={(e) => {
        handlers.onClickCapture(e)
        if (swiped.current) {
          e.stopPropagation()
          e.preventDefault()
          swiped.current = false
        }
      }}
      onContextMenu={handlers.onContextMenu}
    >
      {children}
    </div>
  )
}
