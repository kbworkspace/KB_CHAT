import { useRef } from 'react'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'

/**
 * Phase 13 — one confirmation dialog for destructive Settings/Profile
 * actions. Cancel is focused first; Escape/scrim close only this
 * dialog; the destructive action runs only on the explicit button.
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  busy,
  tone = 'danger',
  onCancel,
  onConfirm,
}: {
  title: string
  body: string
  confirmLabel: string
  busy?: boolean
  tone?: 'danger' | 'primary'
  onCancel: () => void
  onConfirm: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEscapeKey(onCancel, true)
  useFocusTrap(ref, true)
  const titleId = `confirm-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  return (
    <div className="confirm-scrim" onClick={onCancel}>
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={`${titleId}-body`}
        className="confirm-card"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="confirm-title">{title}</h2>
        <p id={`${titleId}-body`} className="confirm-body">{body}</p>
        <div className="confirm-actions">
          <button type="button" autoFocus disabled={busy} onClick={onCancel} className="confirm-cancel">
            Cancel
          </button>
          <button type="button" disabled={busy} onClick={onConfirm} className={tone === 'primary' ? 'confirm-primary' : 'confirm-danger'}>
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
