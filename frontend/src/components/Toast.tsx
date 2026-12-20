import { useRef, useState } from 'react'
import { useToastStore } from '../store/toast'
import { toastSwipeDecision } from '../utils/motion'

function ToastItem({ toast }: { toast: { id: number; message: string; type: string; action?: { label: string; run: () => void } } }) {
  const remove = useToastStore((s) => s.remove)
  const start = useRef<{ x: number; y: number; t: number } | null>(null)
  const [offset, setOffset] = useState(0)
  const t = toast
  return (
    <div
      role={t.type === 'error' ? 'alert' : 'status'}
      className={`pointer-events-auto pl-4 pr-1.5 py-1.5 rounded-xl shadow-lg border text-sm flex items-center gap-2 phase14-toast ${t.type === 'error' ? 'bg-destructive text-destructive-foreground border-destructive' : t.type === 'success' ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-card text-card-foreground'}`}
      style={offset ? { transform: `translateX(${offset}px)`, opacity: Math.max(0.35, 1 - Math.abs(offset) / 220) } : undefined}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) return
        start.current = { x: e.clientX, y: e.clientY, t: performance.now() }
      }}
      onPointerMove={(e) => {
        if (!start.current) return
        const dx = e.clientX - start.current.x
        if (Math.abs(dx) > Math.abs(e.clientY - start.current.y)) setOffset(dx)
      }}
      onPointerUp={(e) => {
        const s = start.current
        start.current = null
        setOffset(0)
        if (s && toastSwipeDecision(e.clientX - s.x, e.clientY - s.y, performance.now() - s.t)) remove(t.id)
      }}
      onPointerCancel={() => { start.current = null; setOffset(0) }}
    >
      <span className="flex-1 py-1.5">{t.message}</span>
      {t.action && (
        <button
          type="button"
          onClick={() => { t.action?.run(); remove(t.id) }}
          className="min-h-[44px] px-3 shrink-0 flex items-center rounded-lg font-semibold underline underline-offset-2 hover:bg-white/10"
        >
          {t.action.label}
        </button>
      )}
      <button type="button" onClick={() => remove(t.id)} aria-label="Dismiss notification" title="Dismiss" className="w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 flex items-center justify-center rounded-lg text-base opacity-80 hover:opacity-100 hover:bg-white/10">
        <span aria-hidden="true">×</span>
      </button>
    </div>
  )
}

export function ToastContainer() {
  const { toasts } = useToastStore()
  if (toasts.length === 0) return null
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[200] space-y-2 w-full max-w-sm px-4 pointer-events-none" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  )
}
