import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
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
  return (
    <header className={`panel-header ${className}`.trim()}>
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
