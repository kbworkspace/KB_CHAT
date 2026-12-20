import { useToastStore } from '../store/toast'

export function ToastContainer() {
  const { toasts, remove } = useToastStore()
  if (toasts.length===0) return null
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[200] space-y-2 w-full max-w-sm px-4 pointer-events-none" aria-live="polite" aria-atomic="false">
      {toasts.map(t=> (
        <div key={t.id} role={t.type==='error' ? 'alert' : 'status'} className={`pointer-events-auto pl-4 pr-1.5 py-1.5 rounded-xl shadow-lg border text-sm flex items-center gap-2 phase14-toast ${t.type==='error' ? 'bg-destructive text-destructive-foreground border-destructive' : t.type==='success' ? 'bg-emerald-600 text-white border-emerald-700' : 'bg-card text-card-foreground'}`}>
          <span className="flex-1 py-1.5">{t.message}</span>
          <button type="button" onClick={()=> remove(t.id)} aria-label="Dismiss notification" title="Dismiss" className="w-11 h-11 min-w-[44px] min-h-[44px] shrink-0 flex items-center justify-center rounded-lg text-base opacity-80 hover:opacity-100 hover:bg-white/10">
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ))}
    </div>
  )
}
