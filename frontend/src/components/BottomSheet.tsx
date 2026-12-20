import { useEffect, useRef, useState } from 'react'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'
import { hapticTick, sheetDragDecision, sheetSnapDecision } from '../utils/motion'

interface BottomSheetProps {
  open: boolean
  onClose: ()=>void
  title?: string
  /** Phase 15 snap points: drag up expands to full, drag down collapses
   *  to half, long/flick drag down from half dismisses. */
  snapPoints?: boolean
  children: React.ReactNode
}

export function BottomSheet({ open, onClose, title, snapPoints, children }: BottomSheetProps) {
  const [snap, setSnap] = useState<'half' | 'full'>('half')
  const sheetRef = useRef<HTMLDivElement>(null)
  const gesture = useRef<{ y: number; t: number; id: number } | null>(null)
  const [dragY, setDragY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const historyPushed = useRef(false)
  useEscapeKey(onClose, open)
  useFocusTrap(sheetRef, open)

  useEffect(()=>{
    if (open) {
      document.body.classList.add('modal-open')
    } else {
      document.body.classList.remove('modal-open')
      setSnap('half')
      setDragY(0)
      setDragging(false)
      gesture.current = null
    }
    return ()=> document.body.classList.remove('modal-open')
  }, [open])

  // Phase 14 drag-to-dismiss: Pointer Events on the handle / title chrome
  // only ([data-sheet-chrome]), never inside scrollable content, so list
  // scrolling, inputs and sliders are untouched. The sheet follows the
  // finger (transform only), snaps back under threshold, and dismisses on
  // a long drag or a velocity flick. Cancel always snaps back. The Done /
  // Close button and Escape remain the non-gesture alternatives.
  const onPointerDown = (e: React.PointerEvent)=>{
    const el = e.target as HTMLElement
    if (!el.closest?.('[data-sheet-chrome]')) return
    if (el.closest('button, a, input, select, textarea')) return
    gesture.current = { y: e.clientY, t: performance.now(), id: e.pointerId }
    setDragging(true)
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId) } catch {}
  }
  const onPointerMove = (e: React.PointerEvent)=>{
    const g = gesture.current
    if (!g || e.pointerId !== g.id) return
    setDragY(sheetDragDecision(e.clientY - g.y, performance.now() - g.t).offset)
  }
  const endDrag = (e: React.PointerEvent, cancelled: boolean)=>{
    const g = gesture.current
    gesture.current = null
    setDragging(false)
    if (!g || e.pointerId !== g.id) { setDragY(0); return }
    const dy = e.clientY - g.y
    const dt = performance.now() - g.t
    setDragY(0)
    if (cancelled) return
    if (snapPoints) {
      const next = sheetSnapDecision(dy, dt, snap)
      if (next === 'close') { hapticTick(); onClose() }
      else if (next !== snap) { hapticTick(8); setSnap(next) }
      return
    }
    if (sheetDragDecision(dy, dt).commit) {
      hapticTick()
      onClose()
    }
  }

  // Back button support — push history entry when opened, pop on close
  useEffect(()=>{
    if (open && !historyPushed.current) {
      historyPushed.current = true
      window.history.pushState({ bottomSheet: true }, '')
      const handler = ()=> {
        historyPushed.current = false
        onClose()
      }
      window.addEventListener('popstate', handler)
      return ()=> {
        window.removeEventListener('popstate', handler)
        // If component unmounts while open, clean up history state
        if (historyPushed.current) {
          historyPushed.current = false
        }
      }
    } else if (!open) {
      historyPushed.current = false
    }
  }, [open, onClose])

  return (
    <>
      <div className={`bottom-sheet-overlay ${open ? 'open' : ''}`} onClick={onClose} />
      <div
        ref={sheetRef}
        tabIndex={-1}
        aria-hidden={!open}
        className={`bottom-sheet ${open ? 'open' : ''} ${dragging ? 'dragging' : ''} ${snapPoints ? `snap-${snap}` : ''}`}
        style={open && dragY !== 0 ? { transform: `translateY(${dragY}px)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-label={title || 'Actions'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e)=>endDrag(e, false)}
        onPointerCancel={(e)=>endDrag(e, true)}
      >
        <div className="bottom-sheet-handle" data-sheet-chrome style={{ touchAction: 'none' }} />
        {title && (
          <div data-sheet-chrome className="flex items-center justify-between px-4 py-3 border-b border-border">
            <h3 className="font-semibold text-sm">{title}</h3>
            <button onClick={onClose} aria-label="Close" className="text-sm text-muted-foreground px-2 min-h-[44px] min-w-[44px] flex items-center justify-center">Done</button>
          </div>
        )}
        <div className="px-2 py-2">
          {children}
        </div>
      </div>
    </>
  )
}

// Bottom sheet action item
export function BottomSheetAction({ icon, label, onClick, destructive, primary }: {
  icon?: React.ReactNode
  label: string
  onClick: ()=>void
  destructive?: boolean
  primary?: boolean
}) {
  return (
    <button
      onClick={onClick}
      className={`w-full min-h-[48px] flex items-center gap-3 px-4 py-3 rounded-xl text-[15px] active:bg-muted transition-colors ${destructive ? 'text-destructive font-medium' : primary ? 'bg-primary/10 text-primary font-semibold shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.28)]' : 'font-medium'}`}
    >
      {icon && <span className="w-5 h-5 flex items-center justify-center">{icon}</span>}
      {label}
    </button>
  )
}
