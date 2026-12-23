import { useEffect, useState, type ReactNode } from 'react'
import { convApi, extendedApi } from '../services/api'
import type { MediaSummary } from '../types'
import {
  MUTE_OPTIONS,
  DISAPPEARING_OPTIONS,
  activeMuteOption,
  muteUntilLabel,
  type MuteDuration,
} from '../utils/profile'
import { Bell, BellOff, FileText, Image as ImageIcon, Link2, Mic, Timer } from 'lucide-react'

/**
 * Phase 28 shared building blocks for Contact Info, Group Info and the
 * user profile sheet: premium section cards, 44px quick actions, timed
 * mute chips, disappearing-timer chips and the media summary row.
 * Semantic theme classes only, so light theme stays correct.
 */

export function InfoSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-muted/30 p-4 space-y-3">
      {title && <h3 className="text-sm font-semibold">{title}</h3>}
      {children}
    </section>
  )
}

export function QuickAction({ label, icon, onClick, disabled }: {
  label: string
  icon: ReactNode
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex-1 min-w-[64px] min-h-[56px] rounded-2xl bg-muted hover:bg-accent flex flex-col items-center justify-center gap-1 text-xs font-medium transition active:scale-[0.97] disabled:opacity-50"
    >
      {icon}
      {label}
    </button>
  )
}

function Chip({ active, disabled, onClick, ariaLabel, children }: {
  active: boolean
  disabled?: boolean
  onClick: () => void
  ariaLabel?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`px-3.5 min-h-[44px] rounded-full text-sm font-medium transition active:scale-95 disabled:opacity-50 ${
        active ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-accent'
      }`}
    >
      {children}
    </button>
  )
}

/**
 * Timed mute: Off / 1h / 8h / 24h / 7d / Always. Initial state comes
 * from the conversation's is_muted + muted_until; every change is a
 * real server call and onChanged lets the parent resync the list.
 */
export function MuteChips({ conversationId, isMuted, mutedUntil, onChanged, onError }: {
  conversationId: number
  isMuted?: boolean | null
  mutedUntil?: string | null
  onChanged?: () => void
  onError?: (message: string) => void
}) {
  const [muted, setMuted] = useState(!!isMuted)
  const [until, setUntil] = useState<string | null>(mutedUntil ?? null)
  const [busy, setBusy] = useState(false)

  // Resync when the parent hands us a fresher conversation object.
  useEffect(() => {
    setMuted(!!isMuted)
    setUntil(mutedUntil ?? null)
  }, [conversationId, isMuted, mutedUntil])

  const active = activeMuteOption(muted, until)
  const untilText = active !== 'off' ? muteUntilLabel(until) : null

  const pick = async (id: 'off' | MuteDuration | 'always') => {
    if (busy || id === active) return
    setBusy(true)
    try {
      const res = id === 'off'
        ? await extendedApi.mute(conversationId, false)
        : await extendedApi.mute(conversationId, true, id === 'always' ? undefined : id)
      if (res?.success === false) throw new Error(res?.message || 'Failed')
      setMuted(res?.data?.is_muted ?? id !== 'off')
      setUntil(res?.data?.muted_until ?? null)
      onChanged?.()
    } catch (e: any) {
      onError?.(e?.response?.data?.detail || 'Could not change mute — try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium flex items-center gap-2">
        {active === 'off'
          ? <Bell className="w-4 h-4 text-primary" aria-hidden="true" />
          : <BellOff className="w-4 h-4 text-primary" aria-hidden="true" />}
        Notifications
        <span className="text-xs font-normal text-muted-foreground">
          {active === 'off' ? 'On' : untilText || 'Muted until you turn it back on'}
        </span>
      </p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Mute duration">
        {MUTE_OPTIONS.map((o) => (
          <Chip key={o.id} active={active === o.id} disabled={busy} onClick={() => void pick(o.id)}
            ariaLabel={o.id === 'off' ? 'Notifications on' : o.id === 'always' ? 'Mute always' : `Mute for ${o.label}`}>
            {o.id === 'off' ? 'On' : o.label}
          </Chip>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        Pick how long to silence this chat. “Always” stays muted until you switch it back on.
      </p>
    </div>
  )
}

/** Disappearing-messages timer. Backend allows 24h / 7d / 90d only. */
export function DisappearingChips({ conversationId, seconds, onChanged, onError }: {
  conversationId: number
  seconds?: number | null
  onChanged?: () => void
  onError?: (message: string) => void
}) {
  const [value, setValue] = useState<number | null>(seconds ?? null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setValue(seconds ?? null) }, [conversationId, seconds])

  const pick = async (next: number | null) => {
    if (busy || next === value) return
    setBusy(true)
    try {
      const res = await convApi.setDisappearing(conversationId, next)
      if (res?.success === false) throw new Error(res?.message || 'Failed')
      setValue(res?.data?.disappearing_seconds ?? next)
      onChanged?.()
    } catch (e: any) {
      onError?.(e?.response?.data?.detail || 'Could not change the timer — try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium flex items-center gap-2">
        <Timer className="w-4 h-4 text-primary" aria-hidden="true" />
        Disappearing messages
      </p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Disappearing messages timer">
        {DISAPPEARING_OPTIONS.map((o) => (
          <Chip key={String(o.seconds)} active={value === o.seconds} disabled={busy} onClick={() => void pick(o.seconds)}
            ariaLabel={o.seconds === null ? 'Disappearing messages off' : `Disappearing after ${o.label}`}>
            {o.label}
          </Chip>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">
        New messages disappear after the timer. It applies to everyone in this chat; screenshots can still capture them.
      </p>
    </div>
  )
}

/** Media / links / docs / voice counts from the media-summary endpoint. */
export function MediaSummaryRow({ conversationId }: { conversationId: number }) {
  const [summary, setSummary] = useState<MediaSummary | null>(null)
  const [failed, setFailed] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let live = true
    setFailed(false)
    convApi.mediaSummary(conversationId)
      .then((r: any) => {
        if (!live) return
        if (r?.success && r.data) setSummary(r.data)
        else setFailed(true)
      })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [conversationId, tick])

  if (failed) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Media counts could not be loaded.</p>
        <button type="button" onClick={() => setTick((n) => n + 1)} className="px-3 min-h-[44px] rounded-full bg-muted text-xs font-medium">
          Retry
        </button>
      </div>
    )
  }
  if (!summary) {
    return <p role="status" className="text-xs text-muted-foreground">Loading media, links and docs…</p>
  }
  const items = [
    { icon: <ImageIcon className="w-4 h-4" aria-hidden="true" />, label: 'Media', count: summary.media },
    { icon: <Link2 className="w-4 h-4" aria-hidden="true" />, label: 'Links', count: summary.links },
    { icon: <FileText className="w-4 h-4" aria-hidden="true" />, label: 'Docs', count: summary.docs },
    { icon: <Mic className="w-4 h-4" aria-hidden="true" />, label: 'Voice', count: summary.voice },
  ]
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-4 gap-2">
        {items.map((it) => (
          <div key={it.label} className="rounded-xl bg-muted px-2 py-2.5 text-center">
            <span className="flex justify-center text-primary">{it.icon}</span>
            <p className="text-base font-semibold leading-tight mt-0.5">{it.count}</p>
            <p className="text-[11px] text-muted-foreground">{it.label}</p>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">{summary.total_messages} messages in this chat</p>
    </div>
  )
}
