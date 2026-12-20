import { forwardRef, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { edgeSwipeBackDecision, hapticTick } from '../utils/motion'
import { ArrowLeft, X } from 'lucide-react'

/**
 * Phase 12 — one slim header + one back/close symbol language for every
 * section except approved Chat home and compact AI header.
 *
 * Symbol rules (Krishna: unify every exit/back symbol):
 * - BackButton (arrow) only navigates back to a previous screen/list.
 * - CloseButton (X) only closes a panel/dialog/sheet/viewer.
 * - Never show both for the same exit; detail views keep Back only.
 * Both are the same 44px circular button, 20px icon, stroke 2.
 */

type NavButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  label: string
  variant?: 'bar' | 'overlay'
}

export const BackButton = forwardRef<HTMLButtonElement, NavButtonProps>(
  function BackButton({ label, variant = 'bar', className = '', title, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        {...rest}
        aria-label={label}
        title={title ?? label}
        className={`panel-nav-btn${variant === 'overlay' ? ' panel-nav-btn-overlay' : ''} ${className}`.trim()}
      >
        <ArrowLeft className="panel-nav-icon" aria-hidden="true" />
      </button>
    )
  },
)

export const CloseButton = forwardRef<HTMLButtonElement, NavButtonProps>(
  function CloseButton({ label, variant = 'bar', className = '', title, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        {...rest}
        aria-label={label}
        title={title ?? label}
        className={`panel-nav-btn${variant === 'overlay' ? ' panel-nav-btn-overlay' : ''} ${className}`.trim()}
      >
        <X className="panel-nav-icon" strokeWidth={2.25} aria-hidden="true" />
      </button>
    )
  },
)

export function PanelHeader({
  title,
  titleId,
  heading = 'h1',
  description,
  leading,
  meta,
  actions,
  className = '',
}: {
  title: ReactNode
  titleId?: string
  heading?: 'h1' | 'h2'
  /** Kept for screen readers; tall visible subtitles are removed. */
  description?: string
  leading?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  className?: string
}) {
  const Heading = heading
  const edgeStart = useRef<{ x: number; y: number; t: number } | null>(null)
  return (
    <header
      className={`panel-header ${className}`.trim()}
      onPointerDown={(e) => {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
        edgeStart.current = { x: e.clientX - rect.left, y: e.clientY, t: performance.now() }
      }}
      onPointerUp={(e) => {
        const start = edgeStart.current
        edgeStart.current = null
        if (!start) return
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
        const dx = e.clientX - rect.left - start.x
        if (edgeSwipeBackDecision(start.x, dx, e.clientY - start.y, performance.now() - start.t)) {
          hapticTick(8)
          // Same action as the visible Back/Close button.
          ;(e.currentTarget as HTMLElement).querySelector<HTMLButtonElement>('.panel-nav-btn')?.click()
        }
      }}
      onPointerCancel={() => { edgeStart.current = null }}
    >
      {leading}
      <div className="panel-header-text">
        <Heading id={titleId} className="panel-header-title">{title}</Heading>
        {description && <p className="sr-only">{description}</p>}
      </div>
      {(meta || actions) && (
        <div className="panel-header-actions">
          {meta}
          {actions}
        </div>
      )}
    </header>
  )
}

/** Dialog/sheet header: title one line + single Close (X) symbol. */
export function DialogHeader({
  title,
  titleId,
  closeLabel,
  onClose,
  closeDisabled,
}: {
  title: ReactNode
  titleId: string
  closeLabel: string
  onClose: () => void
  closeDisabled?: boolean
}) {
  return (
    <div className="panel-dialog-head">
      <h2 id={titleId} className="panel-dialog-title">{title}</h2>
      <CloseButton label={closeLabel} disabled={closeDisabled} onClick={onClose} />
    </div>
  )
}
