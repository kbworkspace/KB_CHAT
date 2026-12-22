import { BrandLogo } from './BrandLogo'

export function LoadingState({ text='Loading Kronizen…' }:{text?:string}) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" aria-label={text} className="app-loading">
      <div className="app-loading-card" aria-hidden="true">
        <span className="app-loading-mark"><BrandLogo size={52} /></span>
        <span className="app-loading-line app-loading-line-wide" />
        <span className="app-loading-line" />
        <span className="app-loading-row"><i /><i /><i /></span>
      </div>
      <p className="app-loading-text">{text}</p>
    </div>
  )
}

export function EmptyState({ icon, title, subtitle }:any) {
  return (
    <div className="flex flex-col items-center justify-center p-8 text-center">
      <div className="w-16 h-16 rounded-2xl bg-muted flex items-center justify-center mb-4 text-muted-foreground">{icon}</div>
      <h3 className="font-semibold">{title}</h3>
      <p className="text-sm text-muted-foreground mt-1 max-w-sm">{subtitle}</p>
    </div>
  )
}

export function ErrorState({ message, onRetry }: {message:string, onRetry?:()=>void}) {
  return (
    <div role="alert" className="p-4 rounded-xl bg-destructive/10 text-destructive text-sm flex justify-between items-center">
      <span>{message}</span>
      {onRetry && <button onClick={onRetry} className="px-4 min-h-[40px] rounded-lg bg-destructive text-destructive-foreground text-xs font-semibold shrink-0">Retry</button>}
    </div>
  )
}
