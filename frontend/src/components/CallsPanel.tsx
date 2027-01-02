import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Phone, Video, PhoneMissed, PhoneIncoming, PhoneOutgoing, X, Search, RotateCcw, Users, MessageSquare, Link2, Copy, Share2, Mic, Volume2,
} from 'lucide-react'
import { callsApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { getPanelCache, setPanelCache } from '../utils/panelCache'
import { useChatStore } from '../store/chat'
import {
  groupCallsByDay, normalizeCalls, recentCallPeople,
  callLinkExpiryLabel, callLinkUrl,
  type CallHistoryItem, type CallLink, type CallType, type NormalizedCall,
} from '../utils/calls'
import { PanelHeader, CloseButton } from './PanelHeader'
import { swipeTabHandlers } from '../utils/motion'
import { LongPressable } from './LongPressable'
import { useFocusTrap } from '../hooks/useDismiss'

export type CallBackTarget = {
  peerId: number
  peerName: string
  peerAvatar?: string | null
  conversationId: number | null
  type: CallType
}

type Filter = 'all' | 'missed'

// Phase 46: shared panel cache of the last successful history, keyed by
// account and prefilled on idle after chat load. First open / reopening
// Calls paints this immediately and refreshes silently instead of showing
// a "Loading calls" skeleton/status over (or instead of) known content.

function timeLabel(date: Date | null): string {
  if (!date) return ''
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function Avatar({ name, missed }: { name: string; missed?: boolean }) {
  return (
    <span className={`calls-avatar${missed ? ' calls-avatar-missed' : ''}`} aria-hidden="true">
      {name.trim()[0]?.toUpperCase() || '?'}
    </span>
  )
}

export function CallsPanel({ onClose, onCallBack, onMessage }: {
  onClose: () => void
  onCallBack?: (target: CallBackTarget) => void
  onMessage?: (conversationId: number) => void
}) {
  const meId = useAuthStore((s) => s.user?.id)
  const cachedCalls = getPanelCache<CallHistoryItem[]>('calls', meId)
  const [rawCalls, setRawCalls] = useState<CallHistoryItem[]>(() => cachedCalls ?? [])
  const [hasLoaded, setHasLoaded] = useState(() => cachedCalls != null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [showNewCall, setShowNewCall] = useState(false)
  const [showCallLink, setShowCallLink] = useState(false)
  const [showDeviceCheck, setShowDeviceCheck] = useState(false)
  const callLinkButtonRef = useRef<HTMLButtonElement | null>(null)
  const deviceCheckButtonRef = useRef<HTMLButtonElement | null>(null)
  const conversations = useChatStore((s: any) => s.conversations)
  const newCallButtonRef = useRef<HTMLButtonElement | null>(null)
  const loadSequenceRef = useRef(0)

  const load = useCallback(() => {
    const sequence = ++loadSequenceRef.current
    setLoading(true)
    setError(null)
    callsApi.history()
      .then((r: any) => {
        // StrictMode/reopen can start overlapping loads. Only the newest
        // response may paint; a stale response must not shrink Call again
        // or leave a loading announcement over finished content.
        if (sequence !== loadSequenceRef.current) return
        if (r.success && Array.isArray(r.data)) {
          const next = r.data
          setPanelCache<CallHistoryItem[]>('calls', meId, next)
          setRawCalls(next)
          setHasLoaded(true)
        } else setError(r.message || 'Could not load your calls.')
      })
      .catch(() => {
        if (sequence !== loadSequenceRef.current) return
        setError('Could not load your calls. Check your connection and try again.')
      })
      .finally(() => {
        if (sequence === loadSequenceRef.current) setLoading(false)
      })
  }, [meId])

  useEffect(load, [load])

  // The picker is the topmost Calls layer. Capture Escape before ChatPage's
  // bubble-phase handler can close the whole Calls panel to Chats.
  useEffect(() => {
    if (!showNewCall) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setShowNewCall(false)
      setSearch('')
      requestAnimationFrame(() => newCallButtonRef.current?.focus())
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [showNewCall])

  const calls = useMemo(() => normalizeCalls(rawCalls, meId), [rawCalls, meId])
  const missedCount = calls.filter((c) => c.missed).length
  const query = search.trim().toLowerCase()
  const visible = calls.filter((c) => {
    if (filter === 'missed' && !c.missed) return false
    if (!query) return true
    return c.peerName.toLowerCase().includes(query) || (c.peerUsername || '').toLowerCase().includes(query)
  })
  const groups = groupCallsByDay(visible)
  // Only the very first load (nothing known yet) is "loading" to the user.
  // A refresh/reopen with history already painted stays silent: no skeleton,
  // no status announcement, and existing rows are never replaced.
  const initialLoading = loading && !hasLoaded
  const refreshing = loading && hasLoaded

  const allPeople = useMemo(() => {
    const byId = new Map<number, CallBackTarget & { username?: string | null }>()
    for (const conv of conversations || []) {
      if (conv?.is_group) continue
      const other = (conv?.members || []).find((m: any) => m.user_id !== meId)
      if (!other?.user_id || byId.has(other.user_id)) continue
      byId.set(other.user_id, {
        peerId: other.user_id,
        peerName: other.display_name || other.username || 'Unknown',
        peerAvatar: other.avatar_url || null,
        conversationId: conv.id ?? null,
        type: 'voice',
        username: other.username || null,
      })
    }
    return [...byId.values()].sort((a, b) => a.peerName.localeCompare(b.peerName))
  }, [conversations, meId])

  const people = useMemo(
    () =>
      allPeople.filter(
        (p) =>
          !query ||
          p.peerName.toLowerCase().includes(query) ||
          (p.username || '').toLowerCase().includes(query),
      ),
    [allPeople, query],
  )
  const recents = useMemo(
    () =>
      recentCallPeople(
        calls,
        8,
        allPeople.map((person) => ({
          peerId: person.peerId,
          peerName: person.peerName,
          peerUsername: person.username,
          conversationId: person.conversationId,
        })),
      ),
    [calls, allPeople],
  )

  const startCall = (call: NormalizedCall, type: CallType) => {
    if (!onCallBack || call.peerId == null) return
    onCallBack({
      peerId: call.peerId,
      peerName: call.peerName,
      conversationId: call.conversationId,
      type,
    })
  }

  const callButtons = (call: NormalizedCall) => {
    if (!onCallBack || call.peerId == null) return null
    return (
      <span className="calls-row-actions">
        <button
          type="button"
          className="calls-icon-btn"
          aria-label={`Voice call ${call.peerName}`}
          title={`Voice call ${call.peerName}`}
          onClick={() => startCall(call, 'voice')}
        >
          <Phone className="w-5 h-5" aria-hidden="true" />
        </button>
        {onMessage && call.conversationId != null && (
          <button
            type="button"
            className="calls-icon-btn"
            aria-label={`Message ${call.peerName}`}
            title={`Message ${call.peerName}`}
            onClick={() => onMessage(call.conversationId!)}
          >
            <MessageSquare className="w-5 h-5" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="calls-icon-btn"
          aria-label={`Video call ${call.peerName}`}
          title={`Video call ${call.peerName}`}
          onClick={() => startCall(call, 'video')}
        >
          <Video className="w-5 h-5" aria-hidden="true" />
        </button>
      </span>
    )
  }

  return (
    <section className="calls-panel kz29-panel" aria-labelledby="calls-title" aria-busy={initialLoading}>
      <PanelHeader
        heading="h2"
        titleId="calls-title"
        title="Calls"
        description="Voice and video calls"
        meta={missedCount > 0 ? (
          <span className="panel-header-pill" role="status">
            {missedCount} missed
          </span>
        ) : undefined}
        actions={<>
        {onCallBack && (
          <button
            ref={newCallButtonRef}
            type="button"
            className="calls-new-btn"
            aria-expanded={showNewCall}
            onClick={() => setShowNewCall((v) => !v)}
          >
            <Phone className="w-4 h-4" aria-hidden="true" /> New call
          </button>
        )}
        <CloseButton label="Close calls" onClick={onClose} />
        </>}
      />

      <div className="calls-toolbar">
        <label className="calls-search">
          <Search className="w-4 h-4" aria-hidden="true" />
          <span className="sr-only">Search calls and people</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search calls and people"
            aria-label="Search calls and people"
            type="search"
            autoComplete="off"
          />
          {search && (
            <button type="button" aria-label="Clear search" onClick={() => setSearch('')} className="calls-search-clear">
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </label>
        <div className="calls-segmented" role="tablist" aria-label="Call history filter" {...swipeTabHandlers(filter === 'all' ? 0 : 1, 2, (i) => setFilter(i === 0 ? 'all' : 'missed'))}>
          {(['all', 'missed'] as Filter[]).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              className={`calls-segment${filter === value ? ' calls-segment-active' : ''}`}
              onClick={() => setFilter(value)}
            >
              {value === 'all' ? 'All' : `Missed${missedCount ? ` (${missedCount})` : ''}`}
            </button>
          ))}
        </div>
      </div>

      <div className="calls-actions-row">
        <button
          ref={callLinkButtonRef}
          type="button"
          className="calls-action-card"
          aria-expanded={showCallLink}
          onClick={() => setShowCallLink(true)}
        >
          <span className="calls-action-tile" aria-hidden="true"><Link2 className="w-5 h-5" /></span>
          <span className="calls-action-text">
            <span className="calls-action-title">Create call link</span>
            <span className="calls-action-sub">Share a link, they ring you</span>
          </span>
        </button>
        <button
          ref={deviceCheckButtonRef}
          type="button"
          className="calls-action-card"
          aria-expanded={showDeviceCheck}
          onClick={() => setShowDeviceCheck(true)}
        >
          <span className="calls-action-tile" aria-hidden="true"><Video className="w-5 h-5" /></span>
          <span className="calls-action-text">
            <span className="calls-action-title">Test camera &amp; mic</span>
            <span className="calls-action-sub">Check before you call</span>
          </span>
        </button>
      </div>

      <div className="calls-scroll">
        {showNewCall && onCallBack && (
          <section className="calls-new" aria-labelledby="calls-new-title">
            <h3 id="calls-new-title" className="calls-section-label">
              <Users className="w-4 h-4" aria-hidden="true" /> People you chat with
            </h3>
            {people.length === 0 ? (
              <p className="calls-note">
                {query ? 'No one matches that search.' : 'Start a chat first, then you can call them from here.'}
              </p>
            ) : (
              <ul className="calls-people">
                {people.map((person) => (
                  <li key={person.peerId} className="calls-person">
                    {person.peerAvatar ? (
                      <img src={person.peerAvatar} alt="" className="calls-avatar calls-avatar-img" />
                    ) : (
                      <Avatar name={person.peerName} />
                    )}
                    <span className="calls-person-text">
                      <span className="calls-person-name">{person.peerName}</span>
                      {person.username && <span className="calls-person-meta">@{person.username}</span>}
                    </span>
                    <span className="calls-row-actions">
                      <button
                        type="button"
                        className="calls-icon-btn"
                        aria-label={`Voice call ${person.peerName}`}
                        title={`Voice call ${person.peerName}`}
                        onClick={() => onCallBack({ ...person, type: 'voice' })}
                      >
                        <Phone className="w-5 h-5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="calls-icon-btn"
                        aria-label={`Video call ${person.peerName}`}
                        title={`Video call ${person.peerName}`}
                        onClick={() => onCallBack({ ...person, type: 'video' })}
                      >
                        <Video className="w-5 h-5" aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {error && hasLoaded && !refreshing && (
          <div className="calls-empty" role="alert">
            <p className="calls-empty-text">Couldn’t refresh your calls. Showing the last loaded history.</p>
            <button type="button" className="calls-retry-btn" onClick={load}>
              <RotateCcw className="w-4 h-4" aria-hidden="true" /> Try again
            </button>
          </div>
        )}

        {hasLoaded && recents.length > 0 && onCallBack && !query && filter === 'all' && (
          <section aria-labelledby="calls-recent-title">
            <h3 id="calls-recent-title" className="calls-section-label">Call again</h3>
            <div className="calls-recents" role="list" aria-label="Recent people">
              {recents.map((call) => (
                <button
                  key={`${call.peerId ?? call.peerName}-${call.id}`}
                  type="button"
                  role="listitem"
                  className="calls-recent"
                  aria-label={`${call.type === 'video' ? 'Video' : 'Voice'} call ${call.peerName} again`}
                  onClick={() => startCall(call, call.type)}
                >
                  <Avatar name={call.peerName} missed={call.missed} />
                  <span className="calls-recent-name">{call.peerName}</span>
                  <span className="calls-recent-kind">
                    {call.type === 'video' ? <Video className="w-3.5 h-3.5" aria-hidden="true" /> : <Phone className="w-3.5 h-3.5" aria-hidden="true" />}
                    {call.type === 'video' ? 'Video' : 'Voice'}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {initialLoading ? (
          <div className="calls-skeleton" role="status" aria-label="Loading calls">
            {[0, 1, 2, 3].map((i) => <div key={i} className="calls-skeleton-row" aria-hidden="true" />)}
          </div>
        ) : error && !hasLoaded ? (
          <div className="calls-empty" role="alert">
            <PhoneMissed className="w-8 h-8" aria-hidden="true" />
            <p className="calls-empty-title">Calls didn’t load</p>
            <p className="calls-empty-text">{error}</p>
            <button type="button" className="calls-retry-btn" onClick={load}>
              <RotateCcw className="w-4 h-4" aria-hidden="true" /> Try again
            </button>
          </div>
        ) : visible.length === 0 && !showNewCall ? (
          <div className="calls-empty">
            <Phone className="w-8 h-8" aria-hidden="true" />
            <p className="calls-empty-title">
              {query ? 'No matching calls' : filter === 'missed' ? 'No missed calls' : 'No calls yet'}
            </p>
            <p className="calls-empty-text">
              {query
                ? 'Try a different name.'
                : filter === 'missed'
                  ? 'You’re all caught up.'
                  : 'Voice and video calls will appear here. Use New call to reach someone you chat with.'}
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.label} aria-label={`${group.label} calls`}>
              <h3 className="calls-section-label">{group.label}</h3>
              <ul className="calls-list">
                {group.calls.map((call) => (
                  <li key={call.id}>
                  <LongPressable
                    className={`calls-row${call.missed ? ' calls-row-missed' : ''}`}
                    onLongPress={() => startCall(call, call.type)}
                    onSwipeRight={() => startCall(call, call.type)}
                    onSwipeLeft={() => { if (onMessage && call.conversationId != null) onMessage(call.conversationId) }}
                  >
                    <Avatar name={call.peerName} missed={call.missed} />
                    <span className="calls-row-text">
                      <span className="calls-row-name">
                        {call.peerName}
                        {call.missed && <span className="calls-missed-pill">Missed</span>}
                      </span>
                      <span className="calls-row-detail">
                        {call.missed ? (
                          <PhoneMissed className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : call.direction === 'incoming' ? (
                          <PhoneIncoming className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <PhoneOutgoing className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {call.detail}
                        {call.startedAt ? ` · ${timeLabel(call.startedAt)}` : ''}
                      </span>
                    </span>
                    {callButtons(call)}
                  </LongPressable>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      {showCallLink && (
        <CallLinkDialog
          onClose={() => {
            setShowCallLink(false)
            requestAnimationFrame(() => callLinkButtonRef.current?.focus())
          }}
        />
      )}
      {showDeviceCheck && (
        <DeviceCheckDialog
          onClose={() => {
            setShowDeviceCheck(false)
            requestAnimationFrame(() => deviceCheckButtonRef.current?.focus())
          }}
        />
      )}
    </section>
  )
}

/* ── Phase 24 dialogs ──────────────────────────────────────────────────
 * One Escape contract: Escape closes the dialog only (capture phase),
 * focus returns to the chip that opened it (parent handles that). */
function useDialogEscape(onClose: () => void) {
  const ref = useRef(onClose)
  ref.current = onClose
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      ref.current()
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [])
}

function DialogShell({ titleId, title, onClose, onEscape, children }: {
  titleId: string
  title: string
  onClose: () => void
  onEscape?: () => void
  children: React.ReactNode
}) {
  useDialogEscape(onEscape ?? onClose)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, true, 'container')
  useEffect(() => { dialogRef.current?.focus() }, [])
  return (
    <div className="calls-dialog-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="calls-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <h3 id={titleId} style={{ flex: 1 }}>{title}</h3>
          <button
            type="button"
            className="calls-icon-btn"
            aria-label={`Close ${title.toLowerCase()}`}
            onClick={onClose}
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

const EXPIRY_CHOICES: Array<{ label: string; hours: number | null }> = [
  { label: '1 day', hours: 24 },
  { label: '7 days', hours: 168 },
  { label: '30 days', hours: 720 },
  { label: 'No expiry', hours: null },
]

function CallLinkDialog({ onClose }: { onClose: () => void }) {
  const [type, setType] = useState<CallType>('video')
  const [expiry, setExpiry] = useState<number | null>(168)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [created, setCreated] = useState<CallLink | null>(null)
  const [links, setLinks] = useState<CallLink[]>([])
  const [linksError, setLinksError] = useState(false)
  const [confirmRevokeId, setConfirmRevokeId] = useState<number | null>(null)
  const [revokingId, setRevokingId] = useState<number | null>(null)
  const keepLinkRef = useRef<HTMLButtonElement | null>(null)
  const [qr, setQr] = useState<{ size: number; path: string } | null>(null)

  const loadLinks = useCallback(() => {
    callsApi.listLinks()
      .then((r: any) => {
        if (r?.success && Array.isArray(r.data)) { setLinks(r.data); setLinksError(false) }
        else setLinksError(true)
      })
      // Keep any links already shown (revoke stays reachable); the
      // error state below explains the list may be incomplete.
      .catch(() => setLinksError(true))
  }, [])
  useEffect(loadLinks, [loadLinks])
  useEffect(() => {
    if (confirmRevokeId != null) requestAnimationFrame(() => keepLinkRef.current?.focus())
  }, [confirmRevokeId])

  const createdUrl = created ? callLinkUrl(created.token, window.location.origin) : ''
  useEffect(() => {
    let cancelled = false
    setQr(null)
    if (!createdUrl) return
    import('uqr')
      .then(({ encode }) => {
        if (cancelled) return
        const result = encode(createdUrl, { ecc: 'M', border: 4 })
        let path = ''
        result.data.forEach((row: boolean[], y: number) => {
          row.forEach((dark: boolean, x: number) => {
            if (dark) path += `M${x} ${y}h1v1h-1z`
          })
        })
        if (path) setQr({ size: result.size, path })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [createdUrl])

  const create = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const r: any = await callsApi.createLink({ call_type: type, expires_in_hours: expiry })
      if (!r?.success || !r.data?.token) throw new Error(r?.message || 'Could not create the link.')
      setCreated(r.data)
      setNotice(null)
      loadLinks()
    } catch (e: any) {
      setError(e?.response?.data?.detail || e?.message || 'Could not create the link. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(createdUrl)
      setNotice('Call link copied.')
    } catch {
      setError('Could not copy — long-press the link to copy it manually.')
    }
  }

  const revoke = async (link: CallLink) => {
    if (link.id == null || revokingId != null) return
    setRevokingId(link.id)
    setError(null)
    setNotice(null)
    try {
      const r: any = await callsApi.revokeLink(link.id)
      if (!r?.success) throw new Error('revoke failed')
      setConfirmRevokeId(null)
      if (created?.id === link.id) setCreated(null)
      setNotice('Call link revoked — it will not ring you again.')
      loadLinks()
    } catch {
      setError('Could not revoke that link — it still works. Try again.')
    } finally {
      setRevokingId(null)
    }
  }

  return (
    <DialogShell
      titleId="call-link-title"
      title="Call link"
      onClose={onClose}
      onEscape={() => { if (confirmRevokeId != null) setConfirmRevokeId(null); else onClose() }}
    >
      <p className="calls-dialog-note">
        Share this link and anyone with a Kronizen account can ring you from it.
        They see your name first and only call when they tap — opening the link
        never rings you by itself. You can revoke it any time.
      </p>
      <div className="calls-choice-row" role="group" aria-label="Call type">
        {(['voice', 'video'] as CallType[]).map((value) => (
          <button
            key={value}
            type="button"
            className="calls-choice"
            aria-pressed={type === value}
            onClick={() => setType(value)}
          >
            {value === 'video' ? 'Video call' : 'Voice call'}
          </button>
        ))}
      </div>
      <div className="calls-choice-row" role="group" aria-label="Link expiry">
        {EXPIRY_CHOICES.map((choice) => (
          <button
            key={choice.label}
            type="button"
            className="calls-choice"
            aria-pressed={expiry === choice.hours}
            onClick={() => setExpiry(choice.hours)}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="calls-dialog-note">{error}</p>}
      {notice && <p role="status" className="calls-dialog-note">{notice}</p>}
      {created ? (
        <>
          {qr && (
            <svg
              className="calls-link-qr"
              viewBox={`0 0 ${qr.size} ${qr.size}`}
              role="img"
              aria-label="QR code for your call link"
            >
              <rect width={qr.size} height={qr.size} fill="#ffffff" />
              <path d={qr.path} fill="#111111" />
            </svg>
          )}
          <span className="calls-link-url">{createdUrl}</span>
          <p className="calls-dialog-note" style={{ textAlign: 'center' }}>
            {created.call_type === 'video' ? 'Video' : 'Voice'} call link · {callLinkExpiryLabel(created)}
          </p>
          <div className="calls-dialog-actions">
            <button type="button" className="calls-dialog-btn calls-dialog-btn-primary" onClick={() => void copy()}>
              <Copy className="w-4 h-4" aria-hidden="true" /> Copy link
            </button>
            {typeof navigator !== 'undefined' && 'share' in navigator && (
              <button
                type="button"
                className="calls-dialog-btn"
                onClick={() => {
                  void navigator.share({
                    title: 'Call me on Kronizen',
                    text: `Call me on Kronizen: ${createdUrl}`,
                    url: createdUrl,
                  }).catch(() => {})
                }}
              >
                <Share2 className="w-4 h-4" aria-hidden="true" /> Share…
              </button>
            )}
          </div>
        </>
      ) : (
        <div className="calls-dialog-actions">
          <button
            type="button"
            className="calls-dialog-btn calls-dialog-btn-primary"
            disabled={busy}
            onClick={() => void create()}
          >
            <Link2 className="w-4 h-4" aria-hidden="true" />
            {busy ? 'Creating…' : 'Create link'}
          </button>
        </div>
      )}
      {(links.length > 0 || linksError) && (
        <>
          <h4 style={{ margin: '18px 0 0', fontSize: 14 }}>Your call links</h4>
          {linksError && (
            <p role="alert" className="calls-dialog-note">
              Your call links could not be loaded, so this list may be incomplete.{' '}
              <button type="button" className="calls-revoke-btn" onClick={loadLinks}>Retry</button>
            </p>
          )}
          <ul className="calls-my-links">
            {links.map((link) => (
              <li key={link.id ?? link.token} className="calls-my-link">
                <span className="calls-my-link-text">
                  <strong>{link.call_type === 'video' ? 'Video' : 'Voice'} call link</strong>
                  {callLinkExpiryLabel(link)} · used {link.use_count} {link.use_count === 1 ? 'time' : 'times'}
                </span>
                {link.state === 'active' && (
                  confirmRevokeId === link.id ? (
                    <>
                      <button
                        ref={keepLinkRef}
                        type="button"
                        className="calls-revoke-btn"
                        style={{ background: 'transparent', color: 'inherit' }}
                        disabled={revokingId != null}
                        onClick={() => setConfirmRevokeId(null)}
                      >
                        Keep link
                      </button>
                      <button
                        type="button"
                        className="calls-revoke-btn"
                        aria-label="Confirm revoke this call link — people holding it will no longer be able to ring you"
                        disabled={revokingId != null}
                        onClick={() => void revoke(link)}
                      >
                        {revokingId === link.id ? 'Revoking…' : 'Revoke it'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="calls-revoke-btn"
                      aria-label={`Revoke ${link.call_type} call link (${callLinkExpiryLabel(link)})`}
                      onClick={() => setConfirmRevokeId(link.id ?? null)}
                    >
                      Revoke
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </DialogShell>
  )
}

function DeviceCheckDialog({ onClose }: { onClose: () => void }) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'live' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [hasCamera, setHasCamera] = useState(false)
  const [hasMic, setHasMic] = useState(false)
  const [micLevel, setMicLevel] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const rafRef = useRef<number>(0)
  const aliveRef = useRef(true)
  const [speakerNote, setSpeakerNote] = useState<string | null>(null)

  const stop = useCallback(() => {
    cancelAnimationFrame(rafRef.current)
    try { void audioCtxRef.current?.close() } catch {}
    audioCtxRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setMicLevel(0)
  }, [])
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; stop() } }, [stop])

  const start = async () => {
    if (phase === 'starting' || phase === 'live') return
    setPhase('starting')
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia) {
      setPhase('error')
      setError('Camera and microphone are not available in this browser.')
      return
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
    } catch {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        setError('Camera unavailable or blocked — microphone check only.')
      } catch (err: any) {
        setPhase('error')
        setError(
          err?.name === 'NotAllowedError'
            ? 'Permission was blocked. Allow camera/microphone for Kronizen in your browser settings, then try again.'
            : 'No camera or microphone could be started on this device.',
        )
        return
      }
    }
    if (!aliveRef.current) {
      // Dialog closed while permission was pending: never leave the
      // camera/mic running behind a closed test.
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    streamRef.current = stream
    setHasCamera(stream.getVideoTracks().length > 0)
    setHasMic(stream.getAudioTracks().length > 0)
    setPhase('live')
    requestAnimationFrame(() => {
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        void videoRef.current.play?.().catch(() => {})
      }
    })
    // Mic level meter from the real stream.
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (Ctx && stream.getAudioTracks().length > 0) {
        const ctx = new Ctx()
        audioCtxRef.current = ctx
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        ctx.createMediaStreamSource(stream).connect(analyser)
        const data = new Uint8Array(analyser.frequencyBinCount)
        const tick = () => {
          analyser.getByteTimeDomainData(data)
          let sum = 0
          for (const v of data) sum += (v - 128) * (v - 128)
          const rms = Math.sqrt(sum / data.length) / 128
          setMicLevel(Math.min(100, Math.round(rms * 320)))
          rafRef.current = requestAnimationFrame(tick)
        }
        tick()
      }
    } catch {}
  }

  const testSpeaker = () => {
    setSpeakerNote(null)
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) { setSpeakerNote('Test sound is not available in this browser.'); return }
      const ctx = new Ctx()
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = 660
      gain.gain.setValueAtTime(0.0001, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.18, ctx.currentTime + 0.05)
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.7)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.75)
      osc.onended = () => { void ctx.close().catch(() => {}) }
      setSpeakerNote('Playing a test sound — you should hear a short tone.')
    } catch {
      setSpeakerNote('Could not play the test sound on this device.')
    }
  }

  return (
    <DialogShell titleId="device-check-title" title="Test camera & mic" onClose={onClose}>
      <p className="calls-dialog-note">
        Check before you call. Nothing is recorded or sent — the preview and
        meter stay on this device, and everything stops when you close this.
      </p>
      {phase === 'live' && hasCamera && (
        <video ref={videoRef} autoPlay muted playsInline className="calls-device-preview" aria-label="Your camera preview" />
      )}
      {phase === 'live' && !hasCamera && (
        <p className="calls-dialog-note">No camera picture — microphone check only.</p>
      )}
      <div className="calls-device-row">
        <Video className="w-5 h-5" aria-hidden="true" /> Camera
        <span className="calls-device-state">
          {phase === 'live' ? (hasCamera ? 'Working' : 'Not available') : phase === 'error' ? 'Not started' : 'Not tested yet'}
        </span>
      </div>
      <div className="calls-device-row">
        <Mic className="w-5 h-5" aria-hidden="true" /> Microphone — speak to see the level
        <span className="calls-device-state">
          {phase === 'live' ? (hasMic ? 'Working' : 'Not available') : phase === 'error' ? 'Not started' : 'Not tested yet'}
        </span>
      </div>
      <div className="calls-mic-meter" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={micLevel}>
        <div className="calls-mic-meter-fill" style={{ width: `${micLevel}%` }} />
      </div>
      {error && <p role="alert" className="calls-dialog-note">{error}</p>}
      {speakerNote && <p role="status" className="calls-dialog-note">{speakerNote}</p>}
      <div className="calls-dialog-actions">
        {phase !== 'live' && (
          <button
            type="button"
            className="calls-dialog-btn calls-dialog-btn-primary"
            disabled={phase === 'starting'}
            onClick={() => void start()}
          >
            {phase === 'starting' ? 'Starting…' : 'Start test'}
          </button>
        )}
        <button type="button" className="calls-dialog-btn" onClick={testSpeaker}>
          <Volume2 className="w-4 h-4" aria-hidden="true" /> Play test sound
        </button>
        <button type="button" className="calls-dialog-btn" onClick={onClose}>
          Done
        </button>
      </div>
    </DialogShell>
  )
}
