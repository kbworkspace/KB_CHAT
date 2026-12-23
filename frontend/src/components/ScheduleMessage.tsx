import { useEffect, useRef, useState } from 'react'
import { CalendarClock, Clock3, PencilLine, SendHorizonal, Trash2, X } from 'lucide-react'
import { scheduledApi } from '../services/api'
import { useToastStore } from '../store/toast'
import { ConfirmDialog } from './ConfirmDialog'

/**
 * Phase 30 — Scheduled, polished. Backend support (scheduled.py /
 * scheduledApi): list (own, unsent, soonest first), create, PATCH
 * content + scheduled_at (edit AND reschedule), DELETE (cancel).
 * There is NO send-now endpoint and PATCH rejects past times, so no
 * fake "Send now" button is offered.
 *
 * Time handling fix: the old form sent the raw datetime-local string,
 * which the backend reads as UTC — messages fired hours off. Values
 * now round-trip through Date/toISOString (real instant) and are shown
 * back in local time.
 */

interface ScheduledItem {
  id: number
  content: string
  scheduled_at: string
  sent: boolean
}

/** ISO instant -> value for <input type="datetime-local"> (local wall time). */
export function toLocalInputValue(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** "Today" / "Tomorrow" / "Mon, 29 Dec" for a scheduled instant. */
export function scheduleDayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = Math.round((startOfDay(d) - startOfDay(now)) / 86400000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

export function scheduleTimeLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** "in 25 min" / "in 3 h" / "in 2 days" / "due now". */
export function scheduleRelativeLabel(iso: string, now = new Date()): string {
  const ms = new Date(iso).getTime() - now.getTime()
  if (Number.isNaN(ms)) return ''
  if (ms <= 60000) return 'due now'
  const mins = Math.round(ms / 60000)
  if (mins < 60) return `in ${mins} min`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `in ${hours} h`
  const days = Math.round(hours / 24)
  return `in ${days} day${days === 1 ? '' : 's'}`
}

/** Quick-pick instants for the form chips. */
export function quickScheduleOptions(now = new Date()): { label: string; value: string }[] {
  const inHour = new Date(now.getTime() + 3600000)
  const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0)
  if (tonight.getTime() <= now.getTime()) tonight.setDate(tonight.getDate() + 1)
  const tomorrow9 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0)
  return [
    { label: 'In 1 hour', value: toLocalInputValue(inHour.toISOString()) },
    { label: tonight.getDate() === now.getDate() ? 'Tonight 8 pm' : 'Tomorrow 8 pm', value: toLocalInputValue(tonight.toISOString()) },
    { label: 'Tomorrow 9 am', value: toLocalInputValue(tomorrow9.toISOString()) },
  ]
}

export default function ScheduleMessage({ convId }: { convId: number }) {
  const [items, setItems] = useState<ScheduledItem[]>([])
  const [loading, setLoading] = useState(true)
  const [content, setContent] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [cancelTarget, setCancelTarget] = useState<ScheduledItem | null>(null)
  const toast = useToastStore((s) => s.push)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const load = async () => {
    setLoadError(false)
    try {
      const res = await scheduledApi.list(convId)
      if (res?.success === false) throw new Error('load failed')
      const list = Array.isArray(res.data) ? res.data : []
      setItems([...list].sort((a, b) => +new Date(a.scheduled_at) - +new Date(b.scheduled_at)))
    } catch {
      setLoadError(true)
    }
    setLoading(false)
  }

  useEffect(() => { void load() }, [convId])

  const resetForm = () => {
    setContent('')
    setScheduledAt('')
    setEditingId(null)
    setFormError(null)
  }

  const handleSend = async () => {
    if (busy) return
    if (!content.trim()) {
      setFormError('Write the message first.')
      textareaRef.current?.focus()
      return
    }
    const when = scheduledAt ? new Date(scheduledAt) : null
    if (!when || Number.isNaN(when.getTime()) || when.getTime() <= Date.now()) {
      setFormError('Pick a time in the future.')
      return
    }
    setFormError(null)
    setBusy(true)
    try {
      // Send the real instant (ISO with zone), not the naive local string.
      const payload = { content: content.trim(), scheduled_at: when.toISOString() }
      if (editingId) await scheduledApi.update(editingId, payload)
      else await scheduledApi.create(convId, payload)
      toast(
        editingId
          ? `Updated — sends ${scheduleDayLabel(payload.scheduled_at)} at ${scheduleTimeLabel(payload.scheduled_at)}`
          : `Scheduled for ${scheduleDayLabel(payload.scheduled_at)} at ${scheduleTimeLabel(payload.scheduled_at)}`,
        'success',
      )
      resetForm()
      await load()
    } catch {
      toast(editingId ? 'Could not update the scheduled message — try again.' : 'Could not schedule the message — try again.', 'error')
    }
    setBusy(false)
  }

  const handleCancel = async (item: ScheduledItem) => {
    try {
      await scheduledApi.cancel(item.id)
      if (editingId === item.id) resetForm()
      toast('Scheduled message cancelled', 'success')
      await load()
    } catch {
      toast('Could not cancel the scheduled message — try again.', 'error')
    }
  }

  const handleEdit = (item: ScheduledItem) => {
    setContent(item.content)
    setScheduledAt(toLocalInputValue(item.scheduled_at))
    setEditingId(item.id)
    setFormError(null)
    requestAnimationFrame(() => {
      textareaRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      textareaRef.current?.focus()
    })
  }

  if (loading) {
    return (
      <div className="kz30-sched" role="status" aria-live="polite" aria-busy="true" aria-label="Loading scheduled messages">
        <div className="kz29-skeleton h-24" aria-hidden="true" />
        <div className="kz29-skeleton h-16" aria-hidden="true" />
        <div className="kz29-skeleton h-16" aria-hidden="true" />
      </div>
    )
  }

  const pending = items.filter((i) => !i.sent)

  return (
    <div className="kz30-sched">
      <form
        className="kz30-sched-form"
        onSubmit={(e) => {
          e.preventDefault()
          void handleSend()
        }}
      >
        <div className="kz30-sched-form-head">
          <span className="kz30-sched-form-icon" aria-hidden="true"><CalendarClock /></span>
          <div>
            <h3>{editingId ? 'Edit scheduled message' : 'Schedule a message'}</h3>
            <p>{editingId ? 'Change the text or pick a new time to reschedule.' : 'It sends itself at the time you pick — even if the app is closed.'}</p>
          </div>
          {editingId && (
            <button type="button" className="kz30-sched-icon-btn" onClick={resetForm} aria-label="Cancel editing" title="Cancel editing">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <label className="sr-only" htmlFor="kz30-sched-content">Scheduled message</label>
        <textarea
          id="kz30-sched-content"
          ref={textareaRef}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="Message to send later…"
          rows={3}
          className="kz30-sched-textarea"
        />
        <div className="kz30-sched-chips" role="group" aria-label="Quick times">
          {quickScheduleOptions().map((opt) => (
            <button
              key={opt.label}
              type="button"
              aria-pressed={scheduledAt === opt.value}
              className={scheduledAt === opt.value ? 'is-active' : ''}
              onClick={() => setScheduledAt(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <label className="sr-only" htmlFor="kz30-sched-when">Scheduled date and time</label>
        <input
          id="kz30-sched-when"
          type="datetime-local"
          value={scheduledAt}
          min={toLocalInputValue(new Date().toISOString())}
          onChange={(e) => setScheduledAt(e.target.value)}
          className="kz30-sched-datetime"
        />
        {scheduledAt && !formError && (
          <p className="kz30-sched-when-preview">
            Sends {scheduleDayLabel(new Date(scheduledAt).toISOString())} at{' '}
            {scheduleTimeLabel(new Date(scheduledAt).toISOString())} ·{' '}
            {scheduleRelativeLabel(new Date(scheduledAt).toISOString())}
          </p>
        )}
        {formError && <p className="kz30-sched-error" role="alert">{formError}</p>}
        <button type="submit" disabled={busy} className="kz30-sched-submit">
          <SendHorizonal aria-hidden="true" />
          {busy ? 'Saving…' : editingId ? 'Save changes' : 'Schedule message'}
        </button>
      </form>

      <div className="kz30-sched-list" aria-label="Your scheduled messages">
        {loadError ? (
          <div className="kz30-sched-empty" role="alert">
            <Clock3 aria-hidden="true" />
            <p className="kz30-sched-empty-title">Could not load scheduled messages</p>
            <p>Check your connection and try again.</p>
            <button type="button" onClick={() => void load()} className="kz30-sched-retry">Retry</button>
          </div>
        ) : pending.length === 0 ? (
          <div className="kz30-sched-empty">
            <Clock3 aria-hidden="true" />
            <p className="kz30-sched-empty-title">Nothing scheduled</p>
            <p>Write a message above and pick a time — birthday wishes at midnight, a reminder before class, anything.</p>
          </div>
        ) : (
          <>
            <p className="kz30-sched-count">{pending.length} scheduled · soonest first</p>
            {pending.map((item) => (
              <article key={item.id} className={`kz30-sched-card ${editingId === item.id ? 'is-editing' : ''}`}>
                <div className="kz30-sched-card-when">
                  <span className="kz30-sched-day">{scheduleDayLabel(item.scheduled_at)}</span>
                  <span className="kz30-sched-time">{scheduleTimeLabel(item.scheduled_at)}</span>
                  <span className="kz30-sched-relative">{scheduleRelativeLabel(item.scheduled_at)}</span>
                </div>
                <p className="kz30-sched-card-text">{item.content}</p>
                <div className="kz30-sched-card-actions">
                  <button type="button" onClick={() => handleEdit(item)} aria-label={`Edit or reschedule: ${item.content.slice(0, 60)}`}>
                    <PencilLine aria-hidden="true" /> Edit / reschedule
                  </button>
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => setCancelTarget(item)}
                    aria-label={`Cancel scheduled message: ${item.content.slice(0, 60)}`}
                  >
                    <Trash2 aria-hidden="true" /> Cancel
                  </button>
                </div>
              </article>
            ))}
          </>
        )}
      </div>

      {cancelTarget && (
        <ConfirmDialog
          title="Cancel this scheduled message?"
          body={`"${cancelTarget.content.slice(0, 90)}" will not be sent ${scheduleDayLabel(cancelTarget.scheduled_at)} at ${scheduleTimeLabel(cancelTarget.scheduled_at)}.`}
          confirmLabel="Cancel message"
          onCancel={() => setCancelTarget(null)}
          onConfirm={() => {
            const target = cancelTarget
            setCancelTarget(null)
            void handleCancel(target)
          }}
        />
      )}
    </div>
  )
}
