import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, Send, ChevronLeft, ChevronRight, ChevronDown, Pause, Play, Mic, Link2, AtSign, Feather, Users, Heart, UserCheck, Lock } from 'lucide-react'
import { CloseButton } from './PanelHeader'
import { statusApi } from '../services/api'
import { useFocusTrap } from '../hooks/useDismiss'
import { pageSwipeDecision } from '../utils/motion'
import {
  resolveStatusBackground, statusTextClass, statusTimeLabel, STATUS_REACTIONS,
  statusFontClass, reactionSummary, linkHost, statusKindBadge, audienceBadgeLabel,
} from '../utils/status'
import { useAuthStore } from '../store/auth'

const AUDIENCE_ICONS: Record<string, typeof Users> = {
  contacts: Users, close_friends: Heart, selected: UserCheck, nobody: Lock,
}

/**
 * Phase 7 — Status viewer redesign.
 * Calm stage, clear progress, pause that actually resumes where it left
 * off, quick reactions + reply for other people, and an honest own-status
 * footer (views, no reply-to-yourself). Focus trap / Escape / arrows /
 * Space behaviour from Phase 5–6 is preserved.
 */

const DURATIONS: Record<string, number> = { video: 15000, audio: 30000 }
const DEFAULT_DURATION = 5000

const reducedMotion = () => typeof window !== 'undefined'
  && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export function StatusViewer({ statuses, startIndex, onClose }: {
  statuses: any[]; startIndex: number; onClose: () => void
}) {
  // Phase 48: never start (or stay) out of range.
  const [idx, setIdx] = useState(() => Math.min(Math.max(startIndex, 0), Math.max(statuses.length - 1, 0)))
  const [paused, setPaused] = useState(reducedMotion)
  const [mediaDurationMs, setMediaDurationMs] = useState<number | null>(null)
  const mediaRef = useRef<HTMLMediaElement | null>(null)
  const currentIdRef = useRef<any>(null)
  const closedEmptyRef = useRef(false)
  const [progress, setProgress] = useState(0)
  const [reply, setReply] = useState('')
  const [replyState, setReplyState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [sentReaction, setSentReaction] = useState<string | null>(null)
  const [ownDetailOpen, setOwnDetailOpen] = useState(false)
  const myId = useAuthStore((st) => st.user?.id ?? null)
  const elapsedRef = useRef(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const swipeRef = useRef<{ x: number; y: number; t: number } | null>(null)
  const swipeConsumed = useRef(false)
  // Phase 15 hold-to-pause: press and hold pauses while held, release
  // resumes (tap still toggles, Pause button/Space remain alternatives).
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const holding = useRef(false)
  const wasPaused = useRef(false)
  const cur = statuses[idx]
  currentIdRef.current = cur?.id ?? null
  useFocusTrap(dialogRef, !!cur, 'container')

  // Empty queue closes; a shrunk queue clamps instead of blanking.
  useEffect(() => {
    if (statuses.length === 0) {
      if (!closedEmptyRef.current) { closedEmptyRef.current = true; onClose() }
    } else if (idx > statuses.length - 1) setIdx(statuses.length - 1)
  }, [statuses.length, idx, onClose])

  const goNext = useCallback(() => {
    if (idx < statuses.length - 1) setIdx(idx + 1)
    else onClose()
  }, [idx, statuses.length, onClose])
  const goPrev = useCallback(() => setIdx((i) => Math.max(0, i - 1)), [])
  // Phase 15 person swipe: jump to the next/previous person's first
  // status when the queue spans people; otherwise step one status.
  const goNextPerson = useCallback(() => {
    const curUser = statuses[idx]?.user_id
    const next = statuses.findIndex((st, i) => i > idx && st.user_id !== curUser)
    if (next >= 0) setIdx(next)
    else goNext()
  }, [idx, statuses, goNext])
  const goPrevPerson = useCallback(() => {
    const curUser = statuses[idx]?.user_id
    let prev = -1
    for (let i = idx - 1; i >= 0; i--) {
      if (statuses[i].user_id !== curUser) { prev = i; break }
    }
    if (prev < 0) { goPrev(); return }
    const prevUser = statuses[prev].user_id
    let first = prev
    while (first > 0 && statuses[first - 1].user_id === prevUser) first--
    setIdx(first)
  }, [idx, statuses, goPrev])

  // Reset per-status state when moving. Pause does not carry over to
  // the next status — except reduced-motion, which stays paused.
  useEffect(() => {
    elapsedRef.current = 0
    setProgress(0)
    setReply('')
    setReplyState('idle')
    setSentReaction(null)
    setOwnDetailOpen(false)
    setMediaDurationMs(null)
    setPaused(reducedMotion()
      || !!document.activeElement?.classList?.contains('status-reply-input'))
  }, [idx])

  // Phase 48: pause/play actually drives the media element.
  useEffect(() => {
    const el = mediaRef.current
    if (!el) return
    if (paused) el.pause()
    else void el.play()?.catch(() => { /* autoplay policy: timer still runs */ })
  }, [paused, idx, cur?.id])

  // Progress timer: pause/resume keeps elapsed time instead of restarting.
  useEffect(() => {
    if (!cur || paused) return
    // Real media length once metadata loads; fixed caps are only the
    // fallback before/without metadata (onEnded also advances).
    const duration = mediaDurationMs ?? DURATIONS[cur.media_type] ?? DEFAULT_DURATION
    const startedAt = Date.now() - elapsedRef.current
    const timer = setInterval(() => {
      elapsedRef.current = Date.now() - startedAt
      const p = Math.min(100, (elapsedRef.current / duration) * 100)
      setProgress(p)
      if (p >= 100) {
        clearInterval(timer)
        goNext()
      }
    }, 50)
    return () => clearInterval(timer)
  }, [idx, cur, paused, goNext, mediaDurationMs])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Arrows/Escape/Space belong to the reply input while typing.
      const t = e.target as HTMLElement | null
      if (t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName || '') || t.isContentEditable)) return
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft') goPrev()
      if (e.key === 'ArrowRight') {
        if (idx < statuses.length - 1) setIdx(idx + 1)
      }
      if (e.key === ' ' && !/INPUT|TEXTAREA|BUTTON/.test((e.target as HTMLElement)?.tagName || '')) {
        e.preventDefault()
        setPaused((p) => !p)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [idx, statuses.length, onClose, goPrev])

  // Mark viewed (own statuses are never marked; server enforces privacy).
  useEffect(() => {
    if (cur && !cur.is_own) statusApi.view(cur.id).catch(() => {})
  }, [idx, cur])

  // Phase 25: reply is quoted in chat server-side; reactions are real
  // (toggle/change, owner notified + aggregate), not emoji chat messages.
  const [myReaction, setMyReaction] = useState<string | null>(null)
  useEffect(() => { setMyReaction(cur?.my_reaction || null) }, [idx, cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const sendReply = async () => {
    const t = reply.trim()
    if (!t || !cur || replyState === 'sending') return
    const statusId = cur.id
    setReplyState('sending')
    try {
      const r: any = await statusApi.reply(statusId, t)
      if (r?.success === false) throw new Error(r.message || 'reply failed')
      // Moved on meanwhile: do not wipe the new status's draft or
      // claim the reply was sent to the person now on screen.
      if (currentIdRef.current !== statusId) return
      setReply('')
      setSentReaction('Reply sent')
      setReplyState('sent')
    } catch { if (currentIdRef.current === statusId) setReplyState('error') }
  }

  const sendReaction = async (emoji: string, label: string) => {
    if (!cur || cur.is_own || replyState === 'sending') return
    const statusId = cur.id
    setReplyState('sending')
    try {
      const r: any = await statusApi.react(statusId, emoji)
      if (r?.success === false) throw new Error(r.message || 'react failed')
      if (currentIdRef.current !== statusId) return
      const next = r?.data?.my_reaction ?? null
      setMyReaction(next)
      setSentReaction(next ? `${label} reaction sent` : 'Reaction removed')
      setReplyState('sent')
    } catch { if (currentIdRef.current === statusId) setReplyState('error') }
  }

  if (!cur) return null
  const name = cur.display_name || cur.username || 'Someone'
  const AudienceIcon = AUDIENCE_ICONS[cur.privacy] || Users
  const audienceLabel = audienceBadgeLabel(cur.privacy, !!cur.is_own, cur.audience_count)
  const mentions: any[] = cur.mentions || []
  const mentionedMe = !!cur.mentioned_me
    || (myId != null && mentions.some((m) => m.user_id === myId))
  const isText = cur.media_type === 'text' || !cur.media_url

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Status from ${name}, ${idx + 1} of ${statuses.length}`}
      className="status-viewer fullscreen-modal"
    >
      <div className="status-viewer-top">
        <div
          className="status-progress"
          role="progressbar"
          aria-label={`Status ${idx + 1} of ${statuses.length}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
        >
          {statuses.map((_, i) => (
            <span key={i} className="status-progress-track" aria-hidden="true">
              <span
                className="status-progress-fill"
                style={{ width: i < idx ? '100%' : i === idx ? `${progress}%` : '0%' }}
              />
            </span>
          ))}
        </div>

        <div className="status-viewer-head">
          <span className="status-avatar status-avatar-viewer" aria-hidden="true">
            {cur.avatar_url
              ? <img src={cur.avatar_url} alt="" />
              : <span>{name.charAt(0).toUpperCase()}</span>}
          </span>
          <span className="status-viewer-who">
            <span className="status-viewer-name">{cur.is_own ? 'My status' : name}</span>
            <span className="status-viewer-meta">
              {statusTimeLabel(cur.created_at)} · {idx + 1} of {statuses.length}
              {paused ? ' · Paused' : ''}
              {statusKindBadge(cur) && (
                <span className="status-kind-badge41">
                  <Feather className="w-3 h-3" aria-hidden="true" /> {statusKindBadge(cur)}
                </span>
              )}
              <span
                className={`status-audience-badge50 status-audience-badge-${cur.privacy || 'contacts'}`}
                aria-label={`Audience: ${audienceLabel}`}
                title={`Who can see this: ${audienceLabel}`}
              >
                <AudienceIcon className="w-3 h-3" aria-hidden="true" /> {audienceLabel}
              </span>
            </span>
          </span>
          {cur.is_own && (
            <span className="status-viewer-views" aria-label={`${cur.view_count ?? 0} views`}>
              <Eye className="w-4 h-4" aria-hidden="true" /> {cur.view_count ?? 0}
            </span>
          )}
          <button
            aria-label={paused ? 'Play status' : 'Pause status'}
            title={paused ? 'Play' : 'Pause'}
            aria-pressed={paused}
            onClick={() => setPaused((p) => !p)}
            className="panel-nav-btn panel-nav-btn-overlay"
          >
            {paused ? <Play className="panel-nav-icon" aria-hidden="true" /> : <Pause className="panel-nav-icon" aria-hidden="true" />}
          </button>
          <CloseButton label="Close status" variant="overlay" onClick={onClose} />
        </div>
      </div>

      <div className="status-stage-wrap">
        <button
          aria-label="Previous status"
          disabled={idx === 0}
          onClick={goPrev}
          className="status-nav-btn status-nav-prev"
        >
          <ChevronLeft className="w-6 h-6" aria-hidden="true" />
        </button>

        <div
          className={`status-stage ${isText ? resolveStatusBackground(cur.background) : ''}`}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('video, audio, a, button, .status-stage-stickers')) return
            swipeRef.current = { x: e.clientX, y: e.clientY, t: performance.now() }
            swipeConsumed.current = false
            wasPaused.current = paused
            if (holdTimer.current) clearTimeout(holdTimer.current)
            holdTimer.current = setTimeout(() => { holding.current = true; setPaused(true) }, 220)
          }}
          onPointerUp={(e) => {
            if ((e.target as HTMLElement).closest('video, audio, a, button, .status-stage-stickers')) return
            if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null }
            if (holding.current) {
              holding.current = false
              swipeConsumed.current = true
              setPaused(wasPaused.current)
            }
            const start = swipeRef.current
            swipeRef.current = null
            if (!start) return
            const dx = e.clientX - start.x
            const dy = e.clientY - start.y
            const page = pageSwipeDecision(dx, dy, performance.now() - start.t)
            if (page === 'next') { swipeConsumed.current = true; goNextPerson() }
            else if (page === 'prev') { swipeConsumed.current = true; goPrevPerson() }
            else if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.4) { swipeConsumed.current = true; onClose() }
          }}
          onPointerCancel={() => {
            if (holdTimer.current) { clearTimeout(holdTimer.current); holdTimer.current = null }
            if (holding.current) { holding.current = false; setPaused(wasPaused.current) }
            swipeRef.current = null
          }}
          onClick={(e) => {
            if (swipeConsumed.current) { swipeConsumed.current = false; return }
            // Phase 25 tap zones: left = previous, right = next, centre = pause/play.
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
            const x = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5
            if (x < 0.3) goPrev()
            else if (x > 0.7) goNext()
            else setPaused((p) => !p)
          }}
          title="Tap left or right for previous or next, centre to pause, hold to pause, swipe down to close"
        >
          {isText ? (
            <div className="status-stage-feather41">
              {cur.kind === 'feather' && cur.prompt_text && (
                <p className="status-stage-prompt41">{cur.prompt_text}</p>
              )}
              <p className={`status-stage-text ${statusTextClass(cur.content)} ${statusFontClass(cur.font_style)}`}>{cur.content}</p>
            </div>
          ) : cur.media_type === 'image' ? (
            <img
              src={cur.media_url}
              alt={cur.caption || `Status photo from ${name}`}
              className="status-stage-media"
            />
          ) : cur.media_type === 'audio' ? (
            <div
              className="status-stage-audio"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
            >
              <span className="status-audio-icon"><Mic className="w-8 h-8" aria-hidden="true" /></span>
              <p className="status-audio-label">Voice status from {cur.is_own ? 'you' : name}</p>
              <audio
                key={cur.id}
                ref={(el) => { mediaRef.current = el }}
                src={cur.media_url}
                controls
                autoPlay={!paused}
                aria-label={`Voice status from ${name}`}
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration
                  if (Number.isFinite(d) && d > 0) setMediaDurationMs(d * 1000)
                }}
                onEnded={() => { if (currentIdRef.current === cur.id) goNext() }}
                onPlay={() => { if (currentIdRef.current === cur.id) setPaused(false) }}
                onPause={(e) => { if (currentIdRef.current === cur.id && !e.currentTarget.ended) setPaused(true) }}
              />
            </div>
          ) : (
            <video
              key={cur.id}
              ref={(el) => { mediaRef.current = el }}
              src={cur.media_url}
              controls
              autoPlay={!paused}
              playsInline
              aria-label={`Status video from ${name}`}
              className="status-stage-media"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration
                if (Number.isFinite(d) && d > 0) setMediaDurationMs(d * 1000)
              }}
              onEnded={() => { if (currentIdRef.current === cur.id) goNext() }}
              onPlay={() => { if (currentIdRef.current === cur.id) setPaused(false) }}
              onPause={(e) => { if (currentIdRef.current === cur.id && !e.currentTarget.ended) setPaused(true) }}
            />
          )}
          {!isText && cur.caption && (
            <p className="status-stage-caption">{cur.caption}</p>
          )}
          {cur.link_url && (
            <div
              className="status-stage-stickers"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
            >
              {cur.link_url && (
                <a
                  className="status-link-sticker25"
                  href={cur.link_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Open link ${linkHost(cur.link_url)}`}
                >
                  <Link2 className="w-4 h-4" aria-hidden="true" />
                  <span>{linkHost(cur.link_url)}</span>
                </a>
              )}
            </div>
          )}
        </div>

        <button
          aria-label="Next status"
          disabled={idx >= statuses.length - 1}
          onClick={() => setIdx((i) => Math.min(statuses.length - 1, i + 1))}
          className="status-nav-btn status-nav-next"
        >
          <ChevronRight className="w-6 h-6" aria-hidden="true" />
        </button>
      </div>

      <div className="status-viewer-foot">
        {replyState === 'sent' && (
          <p role="status" className="status-reply-note status-reply-ok">
            {sentReaction || 'Reply sent'}
          </p>
        )}
        {replyState === 'error' && (
          <p role="alert" className="status-reply-note status-reply-err">
            Could not send. Check your connection and try again.
          </p>
        )}
        {mentions.length > 0 && (
          <div className="status-viewer-mentions50" aria-label="Mentioned people">
            <span className="status-viewer-mentions-label50">
              {mentionedMe && !cur.is_own ? 'You were mentioned' : 'Mentioned'}
            </span>
            {mentions.map((m: any) => {
              const isMe = myId != null && m.user_id === myId
              return (
                <span
                  key={m.user_id}
                  className={`status-mention-chip25 status-mention-chip50${isMe ? ' status-mention-me50' : ''}`}
                >
                  <AtSign className="w-3.5 h-3.5" aria-hidden="true" />
                  {isMe ? 'You' : (m.display_name || m.username || 'Someone')}
                </span>
              )
            })}
          </div>
        )}
        {cur.is_own ? (
          <div className="status-own-detail50">
            <button
              type="button"
              className="status-own-foot status-own-toggle50"
              aria-expanded={ownDetailOpen}
              aria-label={ownDetailOpen ? 'Hide audience and viewers' : 'Show audience and who viewed'}
              onClick={() => { setOwnDetailOpen((v) => !v); setPaused(true) }}
            >
              <Eye className="w-4 h-4" aria-hidden="true" />
              {(cur.view_count ?? 0) === 0
                ? 'No views yet'
                : `${cur.view_count} ${cur.view_count === 1 ? 'person has' : 'people have'} seen this`}
              {reactionSummary(cur.reaction_counts) && (
                <span className="status-own-reactions25"> · {reactionSummary(cur.reaction_counts)}</span>
              )}
              <span className="status-own-toggle-label50">
                Audience &amp; viewers
                <ChevronDown className={`w-4 h-4 status-chevron${ownDetailOpen ? ' status-chevron-open' : ''}`} aria-hidden="true" />
              </span>
            </button>
            {ownDetailOpen && (
              <div className="status-own-panel50">
                <p className="status-own-panel-title50">
                  <AudienceIcon className="w-4 h-4" aria-hidden="true" /> {audienceLabel}
                </p>
                {cur.privacy === 'contacts' && (
                  <p className="status-own-panel-note50">People you chat with can see this.</p>
                )}
                {cur.privacy === 'nobody' && (
                  <p className="status-own-panel-note50">Nobody else can see this.</p>
                )}
                {(cur.privacy === 'selected' || cur.privacy === 'close_friends') && (
                  (cur.audience?.length || 0) > 0 ? (
                    <ul className="status-own-people50" aria-label="Audience">
                      {cur.audience.map((a: any) => (
                        <li key={a.user_id}>
                          <span className="status-avatar status-own-avatar50" aria-hidden="true">
                            {a.avatar_url
                              ? <img src={a.avatar_url} alt="" />
                              : <span>{(a.display_name || a.username || '?').charAt(0).toUpperCase()}</span>}
                          </span>
                          <span>{a.display_name || a.username || 'Someone'}</span>
                          {a.username && a.display_name && <span className="status-own-handle50">@{a.username}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="status-own-panel-note50">
                      {(cur.allowed_user_ids?.length || 0) > 0
                        ? `${cur.allowed_user_ids.length} ${cur.allowed_user_ids.length === 1 ? 'person' : 'people'} can see this. Reopen Status to load their names.`
                        : 'No audience names loaded. Reopen Status to refresh.'}
                    </p>
                  )
                )}
                <p className="status-own-panel-title50">
                  <Eye className="w-4 h-4" aria-hidden="true" /> Viewed by
                </p>
                {cur.viewers == null ? (
                  <p className="status-own-panel-note50">Viewer names are not loaded yet — reopen Status to refresh.</p>
                ) : cur.viewers.length === 0 ? (
                  <p className="status-own-panel-note50">No views yet. Views appear here as people watch.</p>
                ) : (
                  <ul className="status-own-people50" aria-label="Viewers">
                    {cur.viewers.map((v: any) => (
                      <li key={v.viewer_id}>
                        <span className="status-avatar status-own-avatar50" aria-hidden="true">
                          {v.avatar_url
                            ? <img src={v.avatar_url} alt="" />
                            : <span>{(v.display_name || v.username || '?').charAt(0).toUpperCase()}</span>}
                        </span>
                        <span>{v.display_name || v.username || 'Someone'}</span>
                        {v.viewed_at && <span className="status-own-handle50">{statusTimeLabel(v.viewed_at)}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {(cur.reactions?.length || 0) > 0 && (
                  <p className="status-own-panel-note50">
                    {cur.reactions.map((r: any) => `${r.emoji} ${r.display_name || r.username || 'Someone'}`).join(' · ')}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="status-reactions" role="group" aria-label="React to this status">
              {STATUS_REACTIONS.map(({ emoji, label }) => (
                <button
                  key={label}
                  aria-label={`React with ${label}`}
                  aria-pressed={myReaction === emoji}
                  title={label}
                  disabled={replyState === 'sending'}
                  onClick={() => void sendReaction(emoji, label)}
                  className={`status-reaction${myReaction === emoji ? ' status-reaction-sent' : ''}`}
                >
                  <span aria-hidden="true">{emoji}</span>
                </button>
              ))}
            </div>
            <div className="status-reply-row">
              <input
                aria-label={`Reply to ${name}`}
                value={reply}
                onChange={(e) => { setReply(e.target.value); if (replyState !== 'idle') setReplyState('idle') }}
                onFocus={() => setPaused(true)}
                placeholder={`Reply to ${name}…`}
                className="status-reply-input"
                onKeyDown={(e) => { if (e.key === 'Enter') void sendReply() }}
              />
              <button
                aria-label="Send reply"
                title="Send reply"
                disabled={!reply.trim() || replyState === 'sending'}
                onClick={() => void sendReply()}
                className="status-reply-send"
              >
                <Send className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
