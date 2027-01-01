import { useEffect, useMemo, useRef, useState } from 'react'
import { statusApi, extendedApi } from '../services/api'
import { formatTime } from '../utils/format'
import {
  groupStatuses, firstUnseenIndex, STATUS_BACKGROUNDS, resolveStatusBackground,
  statusTextClass, privacyLabel, timeLeftLabel, statusTimeLabel, statusTitle,
  STATUS_FONTS, statusFontClass, reactionSummary,
  statusKindBadge, groupHasFeather, featherDismissKey, isFeatherDismissed,
  planeSenderLabel, canSendPlane, PLANE_THANKS,
  STATUS_MENTION_LIMIT, mentionsOutsideAudience, audienceSummary, peopleNamesSummary,
  type StatusGroup, type StatusLike, type FeatherToday, type PaperPlaneLike,
} from '../utils/status'
import {
  Plus, Eye, Trash2, Image as ImageIcon, Video, Type, Send, Mic,
  Users, UserCheck, Lock, ChevronDown, RefreshCw, CircleDashed, Check, Search,
  Bell, BellOff, Heart, Download, Archive, RotateCcw, Link2, AtSign, Feather, X,
} from 'lucide-react'
import { VoiceRecorder } from './VoiceRecorder'
import { PanelHeader, CloseButton } from './PanelHeader'
import { LongPressable } from './LongPressable'
import { useAuthStore } from '../store/auth'
import { useToastStore } from '../store/toast'
import { getPanelCache, setPanelCache } from '../utils/panelCache'
import { ConfirmDialog } from './ConfirmDialog'

/**
 * Phase 7 — Status home redesign.
 * One clear hierarchy: your status first, then new updates grouped by
 * person (segmented ring = how many updates, accent = unseen), then
 * viewed. Composer is a calm sheet with named backgrounds, media preview,
 * and audience choices explained in plain words. Backend contract and
 * privacy behaviour are unchanged.
 */

function SegmentedRing({ total, unseen, size = 56, children }: {
  total: number; unseen: number; size?: number; children: React.ReactNode
}) {
  const stroke = 2.5
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const segments = Math.max(1, Math.min(total, 12))
  const gap = segments > 1 ? 3 : 0
  const segLen = c / segments - gap
  return (
    <span className="status-ring" style={{ width: size, height: size }} aria-hidden="true">
      <svg width={size} height={size} className="status-ring-svg">
        {Array.from({ length: segments }).map((_, i) => (
          <circle
            key={i}
            cx={size / 2} cy={size / 2} r={r}
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${Math.max(segLen, 2)} ${c - Math.max(segLen, 2)}`}
            strokeDashoffset={-i * (c / segments)}
            className={i < unseen ? 'status-ring-seg status-ring-seg-new' : 'status-ring-seg status-ring-seg-seen'}
          />
        ))}
      </svg>
      <span className="status-ring-inner">{children}</span>
    </span>
  )
}

function Avatar({ url, name, size = 44 }: { url?: string | null; name?: string | null; size?: number }) {
  const initial = (name || '?').trim().charAt(0).toUpperCase() || '?'
  return (
    <span className="status-avatar" style={{ width: size, height: size }} aria-hidden="true">
      {url ? <img src={url} alt="" loading="lazy" /> : <span>{initial}</span>}
    </span>
  )
}

type StatusCache = {
  feed: { my_status: any[]; recent: any[]; viewed: any[]; muted: any[] }
  myFull: any[]
  archive: any[]
}

export function StatusPanel({ onClose, onViewer }: { onClose: () => void; onViewer: (statuses: any[], idx: number) => void }) {
  // Phase 46: seed from the shared panel cache (prefilled on idle after
  // chat load) so first open paints instantly; load() then refreshes
  // silently behind the cached rows instead of a loading skeleton.
  const cachedStatus = getPanelCache<StatusCache>('status', useAuthStore.getState().user?.id ?? null)
  const hasStatusDataRef = useRef(!!cachedStatus)
  // Phase 17: feed also carries a `muted` bucket (people whose
  // statuses you muted server-side); older responses may omit it.
  const [feed, setFeed] = useState<{ my_status: any[]; recent: any[]; viewed: any[]; muted: any[] }>(
    () => cachedStatus?.feed ?? { my_status: [], recent: [], viewed: [], muted: [] },
  )
  const [mutedExpanded, setMutedExpanded] = useState(false)
  const [busyMuteUserId, setBusyMuteUserId] = useState<number | null>(null)
  const [loading, setLoading] = useState(() => !cachedStatus)
  const [loadError, setLoadError] = useState(false)
  const [showComposer, setShowComposer] = useState(false)
  // Phase 41: feather answer handed to the composer (prefilled).
  const [composerSeed, setComposerSeed] = useState<{ content: string; promptId: string; promptText: string } | null>(null)
  const [expandedViews, setExpandedViews] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  // Phase 48: status delete goes through the shared ConfirmDialog
  // (Cancel focused first, status named) like other destructive actions.
  const [pendingDelete, setPendingDelete] = useState<{ id: number; title: string } | null>(null)
  // Own statuses with full viewer lists (/my includes viewers with names).
  const [myFull, setMyFull] = useState<any[]>(() => cachedStatus?.myFull ?? [])
  // Phase 48: /my only replaces the feed copy once it has actually
  // loaded — an empty/failed /my must not hide feed.my_status.
  const [myLoaded, setMyLoaded] = useState(() => !!cachedStatus)
  // Phase 25: own expired statuses archive.
  const [archive, setArchive] = useState<any[]>(() => cachedStatus?.archive ?? [])
  const [archiveError, setArchiveError] = useState(false)
  const [archiveExpanded, setArchiveExpanded] = useState(false)
  const [repostingId, setRepostingId] = useState<number | null>(null)
  const addBtnRef = useRef<HTMLButtonElement>(null)
  const { user } = useAuthStore()
  const toast = useToastStore((s) => s.push)

  const load = async () => {
    // Silent refresh when cached rows are already on screen: a failed
    // refresh keeps them instead of replacing content with an error.
    const silent = hasStatusDataRef.current
    if (!silent) { setLoading(true); setLoadError(false) }
    try {
      const r = await statusApi.feed()
      if (r.success) {
        hasStatusDataRef.current = true
        setFeed({ my_status: [], recent: [], viewed: [], muted: [], ...r.data })
      } else if (!silent) setLoadError(true)
    } catch { if (!silent) setLoadError(true) } finally { setLoading(false) }
    try {
      const m = await statusApi.my()
      if (m.success) { setMyFull(m.data || []); setMyLoaded(true) }
    } catch { /* feed.my_status fallback still shows */ }
    try {
      const a = await statusApi.archive()
      if (a.success) { setArchive(a.data || []); setArchiveError(false) }
      else setArchiveError(true)
    } catch { setArchiveError(true) }
  }
  const myList: StatusLike[] = myLoaded ? myFull : feed.my_status
  useEffect(() => { load() }, [])
  // Write through so reopening (and the next prefetch freshness check)
  // sees the latest rows, including optimistic mute moves. Guarded by
  // hasStatusDataRef so the initial empty state never poisons the cache.
  useEffect(() => {
    if (!hasStatusDataRef.current) return
    setPanelCache<StatusCache>('status', user?.id ?? null, { feed, myFull, archive })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, myFull, archive])

  const { fresh, seen } = useMemo(() => groupStatuses(feed.recent, feed.viewed), [feed.recent, feed.viewed])
  const mutedGroups = useMemo(() => {
    const rows = feed.muted || []
    const grouped = groupStatuses(rows.filter((r: any) => !r.viewed), rows.filter((r: any) => r.viewed))
    return [...grouped.fresh, ...grouped.seen]
  }, [feed.muted])

  // Phase 17: mute/unmute a person server-side (syncs devices),
  // moving their rows between buckets optimistically with rollback.
  const toggleStatusMute = async (g: StatusGroup, mute: boolean) => {
    if (g.userId <= 0 || busyMuteUserId != null) return
    const previous = feed
    setBusyMuteUserId(g.userId)
    setFeed((f) => {
      const mine = (rows: any[]) => rows.filter((r) => r.user_id === g.userId)
      const rest = (rows: any[]) => rows.filter((r) => r.user_id !== g.userId)
      if (mute) {
        return {
          ...f,
          recent: rest(f.recent),
          viewed: rest(f.viewed),
          muted: [...mine(f.recent), ...mine(f.viewed), ...rest(f.muted || [])],
        }
      }
      const rows = mine(f.muted || [])
      return {
        ...f,
        muted: rest(f.muted || []),
        recent: [...rows.filter((r) => !r.viewed), ...f.recent],
        viewed: [...rows.filter((r) => r.viewed), ...f.viewed],
      }
    })
    try {
      const r: any = mute ? await statusApi.muteUser(g.userId) : await statusApi.unmuteUser(g.userId)
      if (r && r.success === false) throw new Error(r.message || 'mute failed')
      toast(mute ? `Muted ${g.displayName}'s statuses` : `Unmuted ${g.displayName}'s statuses`, 'success')
    } catch {
      setFeed(previous)
      toast('Could not change mute. It has been put back.', 'error')
    } finally {
      setBusyMuteUserId(null)
    }
  }
  const myPlayable = useMemo(
    () => [...myList].sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || ''))),
    [myList],
  )
  const soonestExpiry = myList
    .map((s) => s.expires_at)
    .filter(Boolean)
    .sort()[0] as string | undefined

  const handleDelete = (s: any) => {
    setPendingDelete({ id: s.id, title: statusTitle(s) })
  }

  const confirmDelete = async () => {
    if (!pendingDelete || deletingId != null) return
    const { id } = pendingDelete
    setDeletingId(id)
    try {
      await statusApi.del(id)
      // Only a confirmed delete closes the dialog, toasts success and
      // refreshes; a failure keeps the dialog (and the status) in place.
      setPendingDelete(null)
      toast('Status deleted', 'success')
      load()
    } catch {
      toast('Could not delete it. Try again.', 'error')
    } finally { setDeletingId(null) }
  }

  const handleRepost = async (id: number) => {
    if (repostingId != null) return
    setRepostingId(id)
    try {
      const r: any = await statusApi.repost(id)
      if (r?.success === false) throw new Error(r.message || 'repost failed')
      toast('Status reposted for 24 hours', 'success')
      load()
    } catch {
      toast('Could not repost it. Try again.', 'error')
    } finally { setRepostingId(null) }
  }

  const openGroup = (g: StatusGroup) => onViewer(g.playable, firstUnseenIndex(g))

  const closeComposer = () => {
    setShowComposer(false)
    // Return focus to the control that opened the composer.
    requestAnimationFrame(() => addBtnRef.current?.focus({ preventScroll: true }))
  }

  // Escape closes only the composer first and stays in Status. Capture
  // phase + stopPropagation keeps ChatPage's panel dismissal from also
  // firing; a second Escape (composer closed) may close the panel.
  useEffect(() => {
    if (!showComposer) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      closeComposer()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showComposer])

  const renderGroup = (g: StatusGroup, isFresh: boolean, isMuted = false) => (
    <li key={g.userId} className="status-person-row17">
      <LongPressable onLongPress={() => openGroup(g)} onSwipeRight={() => openGroup(g)}>
      <button
        onClick={() => openGroup(g)}
        className="status-person"
        aria-label={`${g.displayName}, ${g.statuses.length} ${g.statuses.length === 1 ? 'update' : 'updates'}${isFresh ? `, ${g.unseenCount} new` : ', viewed'}, ${statusTimeLabel(g.latestAt)}`}
      >
        <SegmentedRing total={g.statuses.length} unseen={g.unseenCount}>
          <Avatar url={g.avatarUrl} name={g.displayName} size={44} />
        </SegmentedRing>
        <span className="status-person-text">
          <span className="status-person-name">
            {g.displayName}
            {isFresh && <span className="status-new-pill">New</span>}
            {groupHasFeather(g.statuses) && (
              <span className="status-kind-badge41"><Feather className="w-3 h-3" aria-hidden="true" /> Feather</span>
            )}
          </span>
          <span className="status-person-meta">
            {g.statuses.length} {g.statuses.length === 1 ? 'update' : 'updates'} · {statusTimeLabel(g.latestAt)}
          </span>
        </span>
        <span className="status-person-preview" aria-hidden="true">
          {g.statuses[0]?.media_url && g.statuses[0]?.media_type !== 'audio'
            ? <img src={g.statuses[0].media_url} alt="" loading="lazy" />
            : <span className={resolveStatusBackground(g.statuses[0]?.background)}>{statusTitle(g.statuses[0] || {} as StatusLike).slice(0, 1)}</span>}
        </span>
      </button>
      </LongPressable>
      <button
        type="button"
        className="status-mute-btn17"
        disabled={busyMuteUserId === g.userId || g.userId <= 0}
        aria-label={isMuted ? `Unmute ${g.displayName}'s statuses` : `Mute ${g.displayName}'s statuses`}
        title={isMuted ? 'Unmute statuses' : 'Mute statuses'}
        onClick={() => void toggleStatusMute(g, !isMuted)}
      >
        {isMuted ? <Bell className="w-4 h-4" aria-hidden="true" /> : <BellOff className="w-4 h-4" aria-hidden="true" />}
        <span>{isMuted ? 'Unmute' : 'Mute'}</span>
      </button>
    </li>
  )

  return (
    <div className="status-panel kz29-panel">
      <PanelHeader
        heading="h2"
        title="Status"
        description="Moments from contacts, gone after 24 hours"
        actions={<CloseButton label="Close status" onClick={onClose} />}
      />

      {loadError && (
        <div role="alert" className="status-error">
          <span>{typeof navigator !== 'undefined' && !navigator.onLine
            ? 'You appear to be offline. Status will load when you reconnect.'
            : 'Status could not be loaded.'}</span>
          <button onClick={load} className="status-error-retry">
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry
          </button>
        </div>
      )}

      <div className="status-scroll">
        {/* ── Phase 41: Morning Feather + Paper Plane ────────────── */}
        <FeatherCard
          onPosted={load}
          onUseComposer={(content, promptId, promptText) => {
            setComposerSeed({ content, promptId, promptText })
            setShowComposer(true)
          }}
        />
        <PaperPlaneSection />

        {/* ── My status ─────────────────────────────────────────── */}
        <section aria-labelledby="status-mine-heading">
          <h3 id="status-mine-heading" className="status-section-label">My status</h3>
          <div className="status-mine-card">
            <button
              onClick={() => (myList.length > 0 ? onViewer(myPlayable, 0) : setShowComposer(true))}
              className="status-mine-main"
              aria-label={myList.length > 0
                ? `View my status, ${myList.length} active`
                : 'Add a status'}
            >
              <SegmentedRing total={Math.max(myList.length, 1)} unseen={myList.length}>
                <Avatar url={user?.avatar_url} name={user?.display_name || user?.username || 'You'} size={44} />
              </SegmentedRing>
              <span className="status-person-text">
                <span className="status-person-name">{user?.display_name || user?.username || 'You'}</span>
                <span className="status-person-meta">
                  {myList.length > 0
                    ? `${myList.length} active${soonestExpiry ? ` · ${timeLeftLabel(soonestExpiry)}` : ''}`
                    : 'Share a moment'}
                </span>
              </span>
            </button>
            <button
              ref={addBtnRef}
              onClick={() => setShowComposer((v) => !v)}
              aria-expanded={showComposer}
              className="status-add-btn"
            >
              <Plus className="w-4 h-4" aria-hidden="true" /> Add
            </button>
          </div>

          {showComposer && (
            <StatusComposer
              seed={composerSeed}
              onCreated={() => { setShowComposer(false); setComposerSeed(null); load() }}
              onClose={() => { setComposerSeed(null); closeComposer() }}
            />
          )}

          {myList.length > 0 && (
            <ul className="status-mine-list">
              {myList.map((s) => {
                const views = s.view_count ?? (s.viewers?.length || 0)
                const expanded = expandedViews === s.id
                return (
                  <li key={s.id} className="status-mine-item">
                    <div className="status-mine-row">
                      <button
                        onClick={() => onViewer(myPlayable, myPlayable.findIndex((x) => x.id === s.id))}
                        className="status-mine-open"
                        aria-label={`View status: ${statusTitle(s)}`}
                      >
                        <span className="status-thumb" aria-hidden="true">
                          {s.media_url && s.media_type !== 'audio'
                            ? <img src={s.media_url} alt="" loading="lazy" />
                            : <span className={resolveStatusBackground(s.background)}>{statusTitle(s).slice(0, 1)}</span>}
                        </span>
                        <span className="status-person-text">
                          <span className="status-mine-name">{statusTitle(s)}</span>
                          <span className="status-person-meta">
                            {statusTimeLabel(s.created_at)}
                            {s.expires_at ? ` · ${timeLeftLabel(s.expires_at)}` : ''}
                            {' · '}{privacyLabel(s.privacy, (s as any).audience_count ?? (s as any).allowed_user_ids?.length)}
                            {statusKindBadge(s) ? ` · ${statusKindBadge(s)}` : ''}
                          </span>
                        </span>
                      </button>
                      <button
                        aria-label={`Who viewed this status, ${views} ${views === 1 ? 'view' : 'views'}`}
                        aria-expanded={expanded}
                        onClick={() => setExpandedViews((v) => (v === s.id ? null : s.id))}
                        className="status-views-btn"
                        title="Who viewed"
                      >
                        <Eye className="w-4 h-4" aria-hidden="true" />
                        <span>{views}</span>
                        <ChevronDown className={`w-3.5 h-3.5 status-chevron${expanded ? ' status-chevron-open' : ''}`} aria-hidden="true" />
                      </button>
                      {s.media_url && (
                        <a
                          href={s.media_url}
                          download
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Download this status"
                          title="Download"
                          className="status-icon-btn"
                        >
                          <Download className="w-4 h-4" aria-hidden="true" />
                        </a>
                      )}
                      <button
                        aria-label="Delete this status"
                        title="Delete status"
                        disabled={deletingId != null}
                        onClick={() => handleDelete(s)}
                        className="status-icon-btn status-icon-btn-danger"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>
                    {expanded && (
                      <div className="status-viewers">
                        {reactionSummary(s.reaction_counts) && (
                          <p className="status-reactions-summary25">
                            <Heart className="w-4 h-4" aria-hidden="true" />
                            {reactionSummary(s.reaction_counts)}
                            {(s.reactions?.length || 0) > 0 && (
                              <span> — {(s.reactions || []).map((r: any) => `${r.emoji} ${r.display_name || r.username || 'Someone'}`).join(', ')}</span>
                            )}
                          </p>
                        )}
                        {(!s.viewers || s.viewers.length === 0) ? (
                          <p className="status-viewers-empty">No views yet. Views appear here as contacts watch.</p>
                        ) : (
                          <ul>
                            {s.viewers.map((v: any) => (
                              <li key={v.viewer_id} className="status-viewer-row">
                                <Avatar url={v.avatar_url} name={v.display_name || v.username} size={32} />
                                <span className="status-viewer-name">{v.display_name || v.username || 'Someone'}</span>
                                {v.viewed_at && <span className="status-viewer-time">{formatTime(v.viewed_at)}</span>}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        {/* ── New updates ───────────────────────────────────────── */}
        <section aria-labelledby="status-new-heading">
          <h3 id="status-new-heading" className="status-section-label">
            New updates{fresh.length > 0 ? ` · ${fresh.length}` : ''}
          </h3>
          {loading ? (
            <div className="status-skeleton" aria-busy="true" aria-label="Loading status updates">
              {[0, 1, 2].map((i) => <div key={i} className="status-skeleton-row" />)}
            </div>
          ) : !loadError && fresh.length === 0 && seen.length === 0 && mutedGroups.length === 0 ? (
            <div className="status-empty">
              <CircleDashed className="w-9 h-9" aria-hidden="true" />
              <p className="status-empty-title">Nothing new yet</p>
              <p className="status-empty-text">
                When your contacts share a status, it will appear here for 24 hours.
              </p>
              <button onClick={() => setShowComposer(true)} className="status-empty-cta">
                <Plus className="w-4 h-4" aria-hidden="true" /> Add your status
              </button>
            </div>
          ) : fresh.length === 0 ? (
            <p className="status-quiet">You are all caught up.</p>
          ) : (
            <ul className="status-people">{fresh.map((g) => renderGroup(g, true))}</ul>
          )}
        </section>

        {/* ── Viewed ────────────────────────────────────────────── */}
        {!loading && seen.length > 0 && (
          <section aria-labelledby="status-viewed-heading">
            <h3 id="status-viewed-heading" className="status-section-label">Viewed</h3>
            <ul className="status-people">{seen.map((g) => renderGroup(g, false))}</ul>
          </section>
        )}

        {/* ── Muted (Phase 17, collapsed by default) ────────────── */}
        {!loading && mutedGroups.length > 0 && (
          <section aria-labelledby="status-muted-heading">
            <h3 id="status-muted-heading" className="status-section-label">
              <button
                type="button"
                className="status-muted-toggle17"
                aria-expanded={mutedExpanded}
                onClick={() => setMutedExpanded((v) => !v)}
              >
                Muted · {mutedGroups.length}
                <ChevronDown className={`w-4 h-4 status-chevron${mutedExpanded ? ' status-chevron-open' : ''}`} aria-hidden="true" />
              </button>
            </h3>
            {mutedExpanded && (
              <ul className="status-people">{mutedGroups.map((g) => renderGroup(g, false, true))}</ul>
            )}
          </section>
        )}

        {/* ── Archive (Phase 25, own expired, collapsed) ─────────── */}
        {!loading && (archive.length > 0 || archiveError) && (
          <section aria-labelledby="status-archive-heading">
            <h3 id="status-archive-heading" className="status-section-label">
              <button
                type="button"
                className="status-muted-toggle17"
                aria-expanded={archiveExpanded}
                onClick={() => setArchiveExpanded((v) => !v)}
              >
                <Archive className="w-4 h-4" aria-hidden="true" /> Archive · {archive.length}
                <ChevronDown className={`w-4 h-4 status-chevron${archiveExpanded ? ' status-chevron-open' : ''}`} aria-hidden="true" />
              </button>
            </h3>
            {archiveError && (
              <div role="alert" className="status-error">
                <span>Your archive could not be loaded{archive.length > 0 ? ' — showing the last loaded copy' : ''}.</span>
                <button onClick={load} className="status-error-retry">
                  <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry
                </button>
              </div>
            )}
            {archiveExpanded && archive.length > 0 && (
              <>
                <p className="status-quiet">Your expired statuses from the last 30 days. Only you can see these.</p>
                <ul className="status-mine-list">
                  {archive.map((s) => (
                    <li key={s.id} className="status-mine-item">
                      <div className="status-mine-row">
                        <span className="status-thumb" aria-hidden="true">
                          {s.media_url && s.media_type !== 'audio'
                            ? <img src={s.media_url} alt="" loading="lazy" />
                            : <span className={resolveStatusBackground(s.background)}>{statusTitle(s).slice(0, 1)}</span>}
                        </span>
                        <span className="status-person-text">
                          <span className="status-mine-name">{statusTitle(s)}</span>
                          <span className="status-person-meta">
                            {statusTimeLabel(s.created_at)} · {s.view_count ?? 0} views
                            {reactionSummary(s.reaction_counts) ? ` · ${reactionSummary(s.reaction_counts)}` : ''}
                          </span>
                        </span>
                        {s.media_url && (
                          <a href={s.media_url} download target="_blank" rel="noopener noreferrer" aria-label="Download archived status" title="Download" className="status-icon-btn">
                            <Download className="w-4 h-4" aria-hidden="true" />
                          </a>
                        )}
                        <button
                          type="button"
                          className="status-repost-btn25"
                          disabled={repostingId === s.id}
                          onClick={() => void handleRepost(s.id)}
                          aria-label={`Repost status: ${statusTitle(s)}`}
                        >
                          <RotateCcw className="w-4 h-4" aria-hidden="true" /> Repost
                        </button>
                        <button
                          aria-label="Delete archived status"
                          title="Delete"
                          disabled={deletingId != null}
                          onClick={() => handleDelete(s)}
                          className="status-icon-btn status-icon-btn-danger"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
      </div>
      {pendingDelete && (
        <ConfirmDialog
          title={`Delete “${pendingDelete.title}”?`}
          body={`People will no longer be able to see “${pendingDelete.title}”.`}
          confirmLabel="Delete status"
          busy={deletingId != null}
          onCancel={() => { if (deletingId == null) setPendingDelete(null) }}
          onConfirm={() => void confirmDelete()}
        />
      )}
    </div>
  )
}

/* ════════════════════════ Composer ════════════════════════ */

type ComposerTab = 'text' | 'image' | 'video' | 'audio'

const TABS: { id: ComposerTab; label: string; icon: typeof Type }[] = [
  { id: 'text', label: 'Text', icon: Type },
  { id: 'image', label: 'Photo', icon: ImageIcon },
  { id: 'video', label: 'Video', icon: Video },
  { id: 'audio', label: 'Voice', icon: Mic },
]

const AUDIENCES = [
  { id: 'contacts', label: 'My contacts', hint: 'People you chat with can see it', icon: Users },
  { id: 'close_friends', label: 'Close Friends', hint: 'Only your saved Close Friends list', icon: Heart },
  { id: 'selected', label: 'Selected people', hint: 'Only the people you pick', icon: UserCheck },
  { id: 'nobody', label: 'Only me', hint: 'Nobody else can see it', icon: Lock },
] as const

function StatusComposer({ onCreated, onClose, seed }: {
  onCreated: () => void; onClose: () => void
  seed?: { content: string; promptId: string; promptText: string } | null
}) {
  const [tab, setTab] = useState<ComposerTab>('text')
  const [content, setContent] = useState(seed?.content || '')
  const [caption, setCaption] = useState('')
  const [bg, setBg] = useState(STATUS_BACKGROUNDS[1].className)
  const [file, setFile] = useState<File | null>(null)
  // Phase 26: composer starts at the user's saved default audience.
  const [privacy, setPrivacy] = useState<string>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('kb_setting_status_default_audience') || '"contacts"')
      return ['contacts', 'close_friends', 'selected', 'nobody'].includes(v) ? v : 'contacts'
    } catch { return 'contacts' }
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [contacts, setContacts] = useState<any[]>([])
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [contactsLoading, setContactsLoading] = useState(false)
  // Phase 48: loaded sentinel — an empty/error result must not retrigger
  // the load effect forever (contacts.length stays 0 in both cases).
  const [contactsLoaded, setContactsLoaded] = useState(false)
  const [contactsError, setContactsError] = useState(false)
  // Phase 50: each picker keeps its own search text (a shared query
  // made the mention/selected/Close Friends pickers filter each other).
  const [selectedQuery, setSelectedQuery] = useState('')
  const [mentionQuery, setMentionQuery] = useState('')
  const [cfQuery, setCfQuery] = useState('')
  const [mentionCapMsg, setMentionCapMsg] = useState<string | null>(null)
  // Phase 25 composer extras.
  const [linkUrl, setLinkUrl] = useState('')
  const [fontStyle, setFontStyle] = useState<string>('classic')
  const [mentionIds, setMentionIds] = useState<number[]>([])
  const [mentionOpen, setMentionOpen] = useState(false)
  // null = not loaded yet (unknown). A load failure keeps null so it
  // can never be mistaken for an empty list and saved over the real one.
  const [closeFriendIds, setCloseFriendIds] = useState<number[] | null>(null)
  const [cfLoadError, setCfLoadError] = useState(false)
  const [cfDraft, setCfDraft] = useState<number[]>([])
  const [cfEditing, setCfEditing] = useState(false)
  const [cfSaving, setCfSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const toast = useToastStore((s) => s.push)

  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])

  const loadCloseFriends = () => {
    setCfLoadError(false)
    statusApi.closeFriends()
      .then((r: any) => {
        if (r?.success === false) throw new Error(r.message || 'load failed')
        const ids = Array.isArray(r?.data?.friend_ids) ? r.data.friend_ids : []
        setCloseFriendIds(ids); setCfDraft(ids)
      })
      .catch(() => setCfLoadError(true))
  }

  useEffect(() => {
    loadCloseFriends()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadContacts = () => {
    if (contactsLoading) return
    setContactsLoading(true); setContactsError(false)
    extendedApi.contacts()
      .then((r: any) => {
        if (r?.success === false) throw new Error(r.message || 'load failed')
        setContacts(r.data || []); setContactsLoaded(true)
      })
      .catch(() => setContactsError(true))
      .finally(() => setContactsLoading(false))
  }

  useEffect(() => {
    if ((privacy !== 'selected' && privacy !== 'close_friends' && !mentionOpen) || contactsLoaded || contactsLoading || contactsError) return
    loadContacts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [privacy, mentionOpen, contactsLoaded, contactsLoading, contactsError])

  const toggleSelected = (id: number) =>
    setSelectedIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const toggleIn = (setter: React.Dispatch<React.SetStateAction<number[]>>) => (id: number) =>
    setter((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const toggleMention = (id: number) => {
    if (mentionIds.includes(id)) {
      setMentionIds((s) => s.filter((x) => x !== id)); setMentionCapMsg(null); return
    }
    if (mentionIds.length >= STATUS_MENTION_LIMIT) {
      setMentionCapMsg(`You can mention up to ${STATUS_MENTION_LIMIT} people. Remove someone to add another.`)
      return
    }
    setMentionIds((s) => [...s, id]); setMentionCapMsg(null)
  }

  const saveCloseFriends = async () => {
    if (cfSaving || closeFriendIds === null) return
    setCfSaving(true)
    try {
      const r: any = await statusApi.saveCloseFriends(cfDraft)
      if (r?.success === false) throw new Error(r.message || 'save failed')
      setCloseFriendIds(r?.data?.friend_ids || cfDraft)
      setCfEditing(false)
      toast('Close Friends saved', 'success')
    } catch {
      setError('Close Friends could not be saved. Try again.')
    } finally { setCfSaving(false) }
  }

  const filterContacts = (query: string) => contacts.filter((c) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return `${c.display_name || ''} ${c.username || ''}`.toLowerCase().includes(q)
  })

  const renderPeoplePicker = (
    pickedIds: number[],
    onToggle: (id: number) => void,
    searchLabel: string,
    query: string,
    setQuery: (v: string) => void,
  ) => {
    const visible = filterContacts(query)
    return (
    <div className="status-contacts">
      <label className="status-contact-search">
        <Search className="w-4 h-4" aria-hidden="true" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search people"
          aria-label={searchLabel}
        />
      </label>
      {contactsError ? (
        <p className="status-contacts-note" role="alert">
          People could not be loaded.{' '}
          <button type="button" className="status-mention-btn25" onClick={loadContacts}>
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry
          </button>
        </p>
      ) : contactsLoading || !contactsLoaded ? (
        <p className="status-contacts-note" aria-busy="true">Loading people…</p>
      ) : contacts.length === 0 ? (
        <p className="status-contacts-note">No contacts yet — chat with someone first.</p>
      ) : visible.length === 0 ? (
        <p className="status-contacts-note">Nobody matches “{query}”.</p>
      ) : (
        <ul className="status-contact-list">
          {visible.map((c: any) => {
            const picked = pickedIds.includes(c.id)
            return (
              <li key={c.id}>
                <label className={`status-contact${picked ? ' status-contact-picked' : ''}`}>
                  <input type="checkbox" checked={picked} onChange={() => onToggle(c.id)} className="sr-only" />
                  <Avatar url={c.avatar_url} name={c.display_name || c.username} size={36} />
                  <span className="status-contact-text">
                    <span className="status-contact-name">{c.display_name || c.username}</span>
                    <span className="status-contact-handle">@{c.username}</span>
                  </span>
                  <span className="status-contact-check" aria-hidden="true">
                    {picked && <Check className="w-4 h-4" />}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
    </div>
    )
  }

  const outsideMentionIds = mentionsOutsideAudience(mentionIds, privacy, selectedIds, closeFriendIds)
  const contactName = (id: number) => {
    const c = contacts.find((x) => x.id === id)
    return c?.display_name || c?.username || 'Someone'
  }
  const linkInvalid = linkUrl.trim().length > 0 && !/^https?:\/\//i.test(linkUrl.trim())
  const canPublish =
    !saving &&
    !linkInvalid &&
    (tab === 'text' ? content.trim().length > 0 : !!file) &&
    (privacy !== 'selected' || selectedIds.length > 0) &&
    (privacy !== 'close_friends' || (closeFriendIds?.length || 0) > 0)

  const publishHint = saving
    ? 'Publishing…'
    : tab === 'text' && !content.trim()
      ? 'Write something first'
      : tab !== 'text' && !file
        ? tab === 'audio' ? 'Record a voice note first' : `Choose a ${tab === 'image' ? 'photo' : 'video'} first`
        : linkInvalid
          ? 'Link must start with https://'
          : privacy === 'close_friends' && closeFriendIds === null
            ? cfLoadError
              ? 'Close Friends could not be loaded — retry above'
              : 'Loading your Close Friends…'
            : privacy === 'close_friends' && (closeFriendIds?.length || 0) === 0
              ? 'Add people to Close Friends first'
              : privacy === 'selected' && selectedIds.length === 0
                ? 'Pick at least one person'
                : `${audienceSummary(privacy, selectedIds, closeFriendIds, contacts)} · 24 hours`

  // Phase 48: switching type drops a file picked for another type (a
  // photo must never publish as a video), and the input is reset so the
  // same file can be re-picked after removing/replacing it.
  const switchTab = (id: ComposerTab) => {
    if (id !== tab) { setFile(null); if (fileRef.current) fileRef.current.value = '' }
    setTab(id); setError(null)
  }
  const MAX_STATUS_BYTES = 10 * 1024 * 1024
  const pickFile = (picked: File | null) => {
    if (!picked) return
    const ext = (picked.name.split('.').pop() || '').toLowerCase()
    const okType = tab === 'image'
      ? ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext) && picked.type.startsWith('image/')
      : tab === 'video'
        ? ['mp4', 'webm'].includes(ext) && picked.type.startsWith('video/')
        : true
    if (!okType) {
      setError(tab === 'image'
        ? 'Choose a JPG, PNG, WebP or GIF photo.'
        : 'Choose an MP4 or WebM video.')
      return
    }
    if (picked.size > MAX_STATUS_BYTES) {
      setError('That file is over 10 MB. Choose a smaller one.')
      return
    }
    setFile(picked); setError(null)
  }
  const clearFile = () => { setFile(null); if (fileRef.current) fileRef.current.value = '' }

  const handleCreate = async () => {
    if (!canPublish) return
    setSaving(true); setError(null)
    try {
      const allowed = privacy === 'selected' ? JSON.stringify(selectedIds) : ''
      let r: any
      if (tab === 'text') {
        const fd = new FormData()
        fd.append('content', content.trim())
        fd.append('media_type', 'text')
        fd.append('background', bg)
        fd.append('privacy', privacy)
        fd.append('font_style', fontStyle)
        if (allowed) fd.append('allowed_ids', allowed)
        if (linkUrl.trim()) fd.append('link_url', linkUrl.trim())
        if (mentionIds.length > 0) fd.append('mentioned_ids', JSON.stringify(mentionIds))
        if (seed) { fd.append('kind', 'feather'); fd.append('prompt_id', seed.promptId) }
        r = await statusApi.create(fd)
      } else {
        const fd = new FormData()
        fd.append('file', file as File)
        fd.append('media_type', tab)
        fd.append('caption', caption.trim())
        fd.append('privacy', privacy)
        if (allowed) fd.append('allowed_ids', allowed)
        if (linkUrl.trim()) fd.append('link_url', linkUrl.trim())
        if (mentionIds.length > 0) fd.append('mentioned_ids', JSON.stringify(mentionIds))
        r = await statusApi.createMedia(fd)
      }
      if (r?.success) {
        toast('Status published', 'success')
        onCreated()
      } else {
        setError('Your status could not be published. Try again.')
      }
    } catch (e: any) {
      setError(e?.response?.data?.detail || 'Your status could not be published. Check your connection and try again.')
    } finally { setSaving(false) }
  }

  return (
    <div className="status-composer" role="group" aria-label="Create a status">
      {seed && (
        <p className="status-feather-banner41" role="status">
          <Feather className="w-4 h-4" aria-hidden="true" />
          Morning Feather — {seed.promptText}
        </p>
      )}
      <div className="status-tabs" role="tablist" aria-label="Status type">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => switchTab(id)}
            className={`status-tab${tab === id ? ' status-tab-active' : ''}`}
          >
            <Icon className="w-4 h-4" aria-hidden="true" /> {label}
          </button>
        ))}
      </div>

      {tab === 'text' && (
        <>
          <div className={`status-text-preview ${bg}`}>
            <textarea
              aria-label="Status text"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Share a thought…"
              className={`status-text-input ${statusTextClass(content)} ${statusFontClass(fontStyle)}`}
              maxLength={200}
              rows={4}
            />
            <span className="status-char-count" aria-hidden="true">{content.length}/200</span>
          </div>
          <div className="status-bg-row" role="group" aria-label="Background colour">
            {STATUS_BACKGROUNDS.map((b) => (
              <button
                key={b.id}
                onClick={() => setBg(b.className)}
                aria-label={`Background: ${b.label}`}
                aria-pressed={bg === b.className}
                title={b.label}
                className={`status-bg-swatch ${b.className}${bg === b.className ? ' status-bg-selected' : ''}`}
              >
                {bg === b.className && <Check className="w-4 h-4" aria-hidden="true" />}
              </button>
            ))}
            <span className="status-bg-name">
              {STATUS_BACKGROUNDS.find((b) => b.className === bg)?.label}
            </span>
          </div>
          <div className="status-font-row25" role="group" aria-label="Font style">
            {STATUS_FONTS.map((font) => (
              <button
                key={font.id}
                type="button"
                aria-pressed={fontStyle === font.id}
                onClick={() => setFontStyle(font.id)}
                className={`status-font-btn25 ${font.className}${fontStyle === font.id ? ' status-font-btn-active25' : ''}`}
              >
                {font.label}
              </button>
            ))}
          </div>
        </>
      )}

      {(tab === 'image' || tab === 'video') && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept={tab === 'image' ? 'image/*' : 'video/*'}
            className="sr-only"
            aria-label={tab === 'image' ? 'Choose a photo for your status' : 'Choose a video for your status'}
            onChange={(e) => { pickFile(e.target.files?.[0] || null); e.target.value = '' }}
          />
          {file && previewUrl ? (
            <div className="status-media-preview">
              {tab === 'image'
                ? <img src={previewUrl} alt="Your status photo preview" />
                : <video src={previewUrl} controls playsInline aria-label="Your status video preview" />}
              <div className="status-media-actions">
                <span className="status-media-name">{file.name}</span>
                <button onClick={() => fileRef.current?.click()} className="status-media-btn">Replace</button>
                <button onClick={clearFile} className="status-media-btn" aria-label="Remove selected file">
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : (
            <button onClick={() => fileRef.current?.click()} className="status-dropzone">
              {tab === 'image'
                ? <ImageIcon className="w-8 h-8" aria-hidden="true" />
                : <Video className="w-8 h-8" aria-hidden="true" />}
              <span className="status-dropzone-title">Choose a {tab === 'image' ? 'photo' : 'video'}</span>
              <span className="status-dropzone-hint">From your device · up to 10 MB</span>
            </button>
          )}
        </>
      )}

      {tab === 'audio' && (
        <>
          <VoiceRecorder variant="status" onSend={(blob) => {
            if (blob.size > MAX_STATUS_BYTES) {
              setError('That voice note is over 10 MB. Record a shorter one.')
              return
            }
            const ext = (blob.type || '').includes('mp4') ? 'm4a' : 'webm'
            setFile(new File([blob], `voice-note.${ext}`, { type: blob.type || 'audio/webm' }))
            setError(null)
          }} />
          {file && previewUrl && (
            <div className="status-audio-preview">
              <audio src={previewUrl} controls aria-label="Your voice status preview" />
              <button onClick={clearFile} className="status-media-btn" aria-label="Discard voice note">
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}

      {tab !== 'text' && (
        <input
          aria-label="Status caption (optional)"
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Add a caption (optional)"
          maxLength={200}
          className="status-caption-input"
        />
      )}

      <label className="status-link-row25">
        <Link2 className="w-4 h-4" aria-hidden="true" />
        <input
          aria-label="Link sticker (optional)"
          value={linkUrl}
          onChange={(e) => setLinkUrl(e.target.value)}
          placeholder="Add a link (optional) — https://…"
          inputMode="url"
          maxLength={500}
        />
      </label>
      <div className="status-mention-block25">
        <button
          type="button"
          className="status-mention-btn25"
          aria-expanded={mentionOpen}
          onClick={() => setMentionOpen((v) => !v)}
        >
          <AtSign className="w-4 h-4" aria-hidden="true" />
          Mention people{mentionIds.length > 0 ? ` · ${mentionIds.length}/${STATUS_MENTION_LIMIT}` : ''}
        </button>
        {mentionIds.length > 0 && (
          <div className="status-picked-chips50" aria-label="Mentioned people">
            {mentionIds.map((id) => (
              <span key={id} className={`status-picked-chip50${outsideMentionIds.includes(id) ? ' status-picked-chip-warn50' : ''}`}>
                <AtSign className="w-3.5 h-3.5" aria-hidden="true" /> {contactName(id)}
                <button
                  type="button"
                  aria-label={`Remove mention of ${contactName(id)}`}
                  onClick={() => toggleMention(id)}
                >
                  <X className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
        {mentionCapMsg && <p className="status-mention-warn50" role="alert">{mentionCapMsg}</p>}
        {outsideMentionIds.length > 0 && (
          <p className="status-mention-warn50" role="alert">
            {peopleNamesSummary(outsideMentionIds, contacts)} cannot see this status with the
            current audience, so they will not get a mention notification. Add them to the
            audience below, change the audience, or remove the mention.
          </p>
        )}
        {mentionOpen && (
          <>
            {renderPeoplePicker(mentionIds, toggleMention, 'Search people to mention', mentionQuery, setMentionQuery)}
            <p className="status-contacts-note" role="status">
              Mentioned people who can see this status are notified and shown on it.
              Up to {STATUS_MENTION_LIMIT} people.
            </p>
          </>
        )}
      </div>

      <fieldset className="status-audience">
        <legend className="status-audience-legend">Who can see this?</legend>
        {AUDIENCES.map(({ id, label, hint, icon: Icon }) => {
          const dynamicHint = id === 'close_friends'
            ? audienceSummary('close_friends', selectedIds, closeFriendIds, contacts)
            : id === 'selected'
              ? audienceSummary('selected', selectedIds, closeFriendIds, contacts)
              : hint
          return (
          <label key={id} className={`status-audience-option${privacy === id ? ' status-audience-selected' : ''}`}>
            <input
              type="radio"
              name="status-privacy"
              value={id}
              checked={privacy === id}
              onChange={() => setPrivacy(id)}
              className="sr-only"
            />
            <Icon className="w-5 h-5" aria-hidden="true" />
            <span className="status-audience-text">
              <span className="status-audience-label">{label}</span>
              <span className="status-audience-hint">{dynamicHint}</span>
            </span>
            {privacy === id && <Check className="w-5 h-5 status-audience-check" aria-hidden="true" />}
          </label>
          )
        })}
        {privacy === 'selected' && (
          <>
            {renderPeoplePicker(selectedIds, toggleSelected, 'Search people who can see this status', selectedQuery, setSelectedQuery)}
            {selectedIds.length > 0 && (
              <div className="status-picked-chips50" aria-label="Selected people">
                {selectedIds.map((id) => (
                  <span key={id} className="status-picked-chip50">
                    {contactName(id)}
                    <button
                      type="button"
                      aria-label={`Remove ${contactName(id)} from audience`}
                      onClick={() => toggleSelected(id)}
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <p className="status-contacts-note" role="status">
              {audienceSummary('selected', selectedIds, closeFriendIds, contacts)}
            </p>
          </>
        )}
        {privacy === 'close_friends' && (
          <div className="status-close-friends25">
            <p className="status-contacts-note" role="status">
              {closeFriendIds === null
                ? cfLoadError
                  ? 'Close Friends could not be loaded. Your saved list has not been changed.'
                  : 'Loading your Close Friends…'
                : closeFriendIds.length === 0
                  ? 'Your Close Friends list is empty.'
                  : audienceSummary('close_friends', selectedIds, closeFriendIds, contacts)}
            </p>
            {closeFriendIds === null && cfLoadError && (
              <button
                type="button"
                className="status-mention-btn25"
                onClick={loadCloseFriends}
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry loading Close Friends
              </button>
            )}
            <button
              type="button"
              className="status-mention-btn25"
              aria-expanded={cfEditing}
              disabled={closeFriendIds === null}
              onClick={() => { setCfDraft(closeFriendIds || []); setCfEditing((v) => !v) }}
            >
              <Heart className="w-4 h-4" aria-hidden="true" /> Edit Close Friends list
            </button>
            {cfEditing && (
              <>
                {renderPeoplePicker(cfDraft, toggleIn(setCfDraft), 'Search people for Close Friends', cfQuery, setCfQuery)}
                <button
                  type="button"
                  className="status-publish-btn"
                  disabled={cfSaving || closeFriendIds === null}
                  onClick={() => void saveCloseFriends()}
                >
                  {cfSaving ? 'Saving…' : 'Save Close Friends'}
                </button>
              </>
            )}
          </div>
        )}
      </fieldset>

      {error && <p role="alert" className="status-composer-error">{error}</p>}

      <div className="status-composer-foot">
        <p className="status-publish-hint" role="status">{publishHint}</p>
        <div className="status-composer-actions">
          <button onClick={onClose} disabled={saving} className="status-cancel-btn">Cancel</button>
          <button onClick={handleCreate} disabled={!canPublish} className="status-publish-btn">
            <Send className="w-4 h-4" aria-hidden="true" />
            {saving ? 'Publishing…' : 'Publish'}
          </button>
        </div>
      </div>
    </div>
  )
}

/* ═══════════ Phase 41: Morning Feather card ═══════════ */

function FeatherCard({ onPosted, onUseComposer }: {
  onPosted: () => void
  onUseComposer: (content: string, promptId: string, promptText: string) => void
}) {
  const [today, setToday] = useState<FeatherToday | null>(null)
  const [answer, setAnswer] = useState('')
  // Seed dismissal from today's (UTC) key so a load failure does not
  // resurrect a card the user already dismissed.
  const [dismissed, setDismissed] = useState(() => isFeatherDismissed(
    typeof localStorage !== 'undefined' ? localStorage : null,
    new Date().toISOString().slice(0, 10),
  ))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const toast = useToastStore((st) => st.push)

  const loadToday = () => {
    setLoadFailed(false)
    statusApi.featherToday()
      .then((r: any) => {
        if (r?.success === false) throw new Error(r.message || 'load failed')
        setToday(r.data)
        setDismissed(isFeatherDismissed(
          typeof localStorage !== 'undefined' ? localStorage : null, r.data.date,
        ))
      })
      .catch(() => setLoadFailed(true))
  }
  useEffect(() => { loadToday() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  if (dismissed) return null
  if (!today) {
    // Honest failure, not a silently missing card.
    return loadFailed ? (
      <section aria-labelledby="status-feather-heading" className="status-feather41">
        <h3 id="status-feather-heading" className="status-feather-title41">
          <Feather className="w-4 h-4" aria-hidden="true" /> Morning Feather
        </h3>
        <p className="status-contacts-note" role="alert">
          Today's feather could not be loaded.{' '}
          <button type="button" className="status-mention-btn25" onClick={loadToday}>
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry
          </button>
        </p>
      </section>
    ) : null
  }

  const dismiss = () => {
    try { localStorage.setItem(featherDismissKey(today.date), '1') } catch { /* private mode */ }
    setDismissed(true)
  }

  const post = async () => {
    const text = answer.trim()
    if (!text || busy) return
    setBusy(true); setError(null)
    try {
      let privacy = 'contacts'
      try {
        const v = JSON.parse(localStorage.getItem('kb_setting_status_default_audience') || '"contacts"')
        if (['contacts', 'close_friends', 'selected', 'nobody'].includes(v) && v !== 'selected') privacy = v
      } catch { /* default contacts */ }
      const r: any = await statusApi.postFeather(text, today.prompt_id, privacy)
      if (r?.success === false) throw new Error(r.message || 'post failed')
      setToday({ ...today, already_answered: true })
      toast('Your feather is drifting for 24 hours', 'success')
      onPosted()
    } catch (e: any) {
      setError(e?.response?.data?.detail || 'Your feather could not be shared. Try again.')
    } finally { setBusy(false) }
  }

  return (
    <section aria-labelledby="status-feather-heading" className="status-feather41">
      <div className="status-feather-head41">
        <h3 id="status-feather-heading" className="status-feather-title41">
          <Feather className="w-4 h-4" aria-hidden="true" /> Morning Feather
        </h3>
        <button type="button" className="status-feather-dismiss41" aria-label="Dismiss today's feather" onClick={dismiss}>
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <p className="status-feather-prompt41">{today.prompt_en}</p>
      {today.already_answered ? (
        <p className="status-feather-done41" role="status">
          <Check className="w-4 h-4" aria-hidden="true" />
          You shared today's feather. It drifts away in 24 hours — replies land in chat.
        </p>
      ) : (
        <>
          <label className="sr-only" htmlFor="feather-answer">Your answer</label>
          <textarea
            id="feather-answer"
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="One line is enough…"
            maxLength={200}
            rows={2}
            className="status-feather-input41"
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void post() }}
          />
          {error && <p role="alert" className="status-composer-error">{error}</p>}
          <div className="status-feather-actions41">
            <button
              type="button"
              className="status-feather-composer41"
              onClick={() => onUseComposer(answer.trim(), today.prompt_id, today.prompt_en)}
            >
              Open in composer
            </button>
            <button
              type="button"
              className="status-publish-btn"
              disabled={!answer.trim() || busy}
              onClick={() => void post()}
            >
              <Feather className="w-4 h-4" aria-hidden="true" />
              {busy ? 'Sharing…' : 'Share feather'}
            </button>
          </div>
          <p className="status-feather-hint41">Visible to your status audience for 24 hours.</p>
        </>
      )}
    </section>
  )
}

/* ═══════════ Phase 41: Paper Plane section ═══════════ */

function PaperPlaneSection() {
  const [inbox, setInbox] = useState<PaperPlaneLike[]>([])
  const [sent, setSent] = useState<PaperPlaneLike[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [contactsLoaded, setContactsLoaded] = useState(false)
  const [contactsError, setContactsError] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  const [contacts, setContacts] = useState<any[]>([])
  const [recipientId, setRecipientId] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [prompt, setPrompt] = useState('')
  const [reveal, setReveal] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({})
  const toast = useToastStore((st) => st.push)

  const load = async () => {
    try {
      const r: any = await statusApi.planes()
      if (r?.success === false) throw new Error(r.message || 'load failed')
      setInbox(r.data?.inbox || [])
      setSent(r.data?.sent || [])
      setLoadError(false)
    } catch { setLoadError(true) } finally { setLoaded(true) }
  }
  useEffect(() => { void load() }, [])

  // Escape closes the fold-a-plane form first, staying in Status.
  useEffect(() => {
    if (!sendOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation(); setSendOpen(false)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [sendOpen])

  const loadPlaneContacts = () => {
    setContactsError(false)
    extendedApi.contacts()
      .then((r: any) => {
        if (r?.success === false) throw new Error(r.message || 'load failed')
        setContacts(r.data || []); setContactsLoaded(true)
      })
      .catch(() => setContactsError(true))
  }
  useEffect(() => {
    if (!sendOpen || contactsLoaded || contactsError) return
    loadPlaneContacts()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sendOpen, contactsLoaded, contactsError])

  const send = async () => {
    if (!canSendPlane(note, recipientId) || busy) return
    setBusy(true); setError(null)
    try {
      const r: any = await statusApi.sendPlane(recipientId as number, note.trim(), reveal, prompt.trim() || undefined)
      if (r?.success === false) throw new Error(r.message || 'send failed')
      toast(reveal ? 'Paper plane sent' : 'Anonymous paper plane sent', 'success')
      setNote(''); setPrompt(''); setRecipientId(null); setSendOpen(false)
      void load()
    } catch (e: any) {
      setError(e?.response?.data?.detail || 'Your plane could not fly. Try again.')
    } finally { setBusy(false) }
  }

  const reply = async (plane: PaperPlaneLike) => {
    const text = (replyDrafts[plane.id] || '').trim()
    if (!text || busy) return
    setBusy(true)
    try {
      const r: any = await statusApi.replyPlane(plane.id, text)
      if (r?.success === false) throw new Error(r.message || 'reply failed')
      toast(r.data?.conversation_id ? 'Reply sent to chat' : 'Reply flown back', 'success')
      void load()
    } catch (e: any) {
      toast(e?.response?.data?.detail || 'Reply could not be sent.', 'error')
    } finally { setBusy(false) }
  }

  const thank = async (plane: PaperPlaneLike, emoji: string) => {
    if (busy) return
    setBusy(true)
    try {
      const r: any = await statusApi.thankPlane(plane.id, emoji)
      if (r?.success === false) throw new Error(r.message || 'thank failed')
      void load()
    } catch {
      toast('Thank-you could not be sent.', 'error')
    } finally { setBusy(false) }
  }

  return (
    <section aria-labelledby="status-plane-heading" className="status-plane41">
      <div className="status-feather-head41">
        <h3 id="status-plane-heading" className="status-feather-title41">
          <Send className="w-4 h-4" aria-hidden="true" /> Paper Planes
        </h3>
        <button
          type="button"
          className="status-feather-composer41"
          aria-expanded={sendOpen}
          onClick={() => setSendOpen((v) => !v)}
        >
          {sendOpen ? 'Close' : 'Fold a plane'}
        </button>
      </div>

      {sendOpen && (
        <div className="status-plane-send41">
          <p className="status-feather-hint41">
            A kind note to one person you chat with. It lands in their Status for 24 hours.
          </p>
          {contactsError ? (
            <p className="status-contacts-note" role="alert">
              Contacts could not be loaded.{' '}
              <button type="button" className="status-mention-btn25" onClick={loadPlaneContacts}>
                <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry
              </button>
            </p>
          ) : !contactsLoaded ? (
            <p className="status-contacts-note" aria-busy="true">Loading people…</p>
          ) : contacts.length === 0 ? (
            <p className="status-contacts-note">No contacts yet — chat with someone first.</p>
          ) : (
            <div className="status-plane-contacts41" role="radiogroup" aria-label="Who receives this plane?">
              {contacts.map((c: any) => (
                <label key={c.id} className={`status-plane-contact41${recipientId === c.id ? ' status-plane-contact-picked41' : ''}`}>
                  <input
                    type="radio"
                    name="plane-recipient"
                    className="sr-only"
                    checked={recipientId === c.id}
                    onChange={() => setRecipientId(c.id)}
                  />
                  <Avatar url={c.avatar_url} name={c.display_name || c.username} size={32} />
                  <span>{c.display_name || c.username}</span>
                  {recipientId === c.id && <Check className="w-4 h-4" aria-hidden="true" />}
                </label>
              ))}
            </div>
          )}
          <label className="sr-only" htmlFor="plane-note">Kind note</label>
          <textarea
            id="plane-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Write a kind note…"
            maxLength={500}
            rows={3}
            className="status-feather-input41"
          />
          <label className="sr-only" htmlFor="plane-prompt">Question (optional)</label>
          <input
            id="plane-prompt"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Add a question (optional)"
            maxLength={200}
            className="status-caption-input"
          />
          <label className="status-plane-reveal41">
            <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} />
            <span>
              Show my name
              <small>{reveal
                ? 'They will see it is from you, and replies can continue in chat.'
                : 'Anonymous: your name is never shown. Their reply flies back on the plane.'}</small>
            </span>
          </label>
          {error && <p role="alert" className="status-composer-error">{error}</p>}
          <button
            type="button"
            className="status-publish-btn status-plane-send-btn41"
            disabled={!canSendPlane(note, recipientId) || busy}
            onClick={() => void send()}
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            {busy ? 'Folding…' : 'Send plane'}
          </button>
        </div>
      )}

      {loaded && loadError && (
        <div role="alert" className="status-error">
          <span>Paper Planes could not be loaded{inbox.length + sent.length > 0 ? ' — showing the last loaded copy' : ''}.</span>
          <button onClick={() => void load()} className="status-error-retry">
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Retry
          </button>
        </div>
      )}
      {loaded && !loadError && inbox.length === 0 && sent.length === 0 && !sendOpen && (
        <p className="status-plane-empty41">
          No paper planes yet. Fold one for a friend — kind notes only, gone in 24 hours.
        </p>
      )}

      {inbox.length > 0 && (
        <ul className="status-plane-list41" aria-label="Planes you received">
          {inbox.map((plane) => (
            <li key={plane.id} className="status-plane-card41">
              <p className="status-plane-from41">
                <span className="status-kind-badge41"><Send className="w-3 h-3" aria-hidden="true" /> Paper Plane</span>
                {' '}from {planeSenderLabel(plane)}
                {plane.expires_at ? ` · ${timeLeftLabel(plane.expires_at)}` : ''}
              </p>
              {plane.prompt && <p className="status-plane-prompt41">{plane.prompt}</p>}
              <p className="status-plane-note41">{plane.note}</p>
              <div className="status-plane-thanks41" role="group" aria-label="Thank the sender">
                {PLANE_THANKS.map(({ emoji, label }) => (
                  <button
                    key={label}
                    type="button"
                    aria-label={`Thank with ${label}`}
                    aria-pressed={plane.thank_emoji === emoji}
                    disabled={busy}
                    onClick={() => void thank(plane, emoji)}
                    className={`status-reaction${plane.thank_emoji === emoji ? ' status-reaction-sent' : ''}`}
                  >
                    <span aria-hidden="true">{emoji}</span>
                  </button>
                ))}
              </div>
              {plane.reply_text ? (
                <p className="status-plane-replied41" role="status">You replied: “{plane.reply_text}”</p>
              ) : (
                <div className="status-reply-row">
                  <input
                    aria-label={`Reply to ${planeSenderLabel(plane)}`}
                    value={replyDrafts[plane.id] || ''}
                    onChange={(e) => setReplyDrafts((d) => ({ ...d, [plane.id]: e.target.value }))}
                    placeholder={plane.reveal_sender ? 'Reply — continues in chat…' : 'Reply flies back anonymously…'}
                    maxLength={500}
                    className="status-reply-input"
                    onKeyDown={(e) => { if (e.key === 'Enter') void reply(plane) }}
                  />
                  <button
                    type="button"
                    aria-label="Send plane reply"
                    disabled={!(replyDrafts[plane.id] || '').trim() || busy}
                    onClick={() => void reply(plane)}
                    className="status-reply-send"
                  >
                    <Send className="w-5 h-5" aria-hidden="true" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {sent.length > 0 && (
        <>
          <h4 className="status-section-label">Planes you sent</h4>
          <ul className="status-plane-list41" aria-label="Planes you sent">
            {sent.map((plane) => (
              <li key={plane.id} className="status-plane-card41">
                <p className="status-plane-from41">
                  To {plane.recipient?.display_name || plane.recipient?.username || 'a friend'}
                  {plane.reveal_sender ? '' : ' · sent anonymously'}
                  {plane.expires_at ? ` · ${timeLeftLabel(plane.expires_at)}` : ''}
                </p>
                <p className="status-plane-note41">{plane.note}</p>
                {plane.thank_emoji && (
                  <p className="status-plane-replied41" role="status">{plane.thank_emoji} They thanked your plane</p>
                )}
                {plane.reply_text && (
                  <p className="status-plane-replied41" role="status">Reply: “{plane.reply_text}”</p>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
