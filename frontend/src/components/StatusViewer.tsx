import { useCallback, useEffect, useRef, useState } from 'react'
import { Eye, Send, ChevronLeft, ChevronRight, Pause, Play, Mic } from 'lucide-react'
import { CloseButton } from './PanelHeader'
import { statusApi, convApi, msgApi } from '../services/api'
import { useFocusTrap } from '../hooks/useDismiss'
import { pageSwipeDecision } from '../utils/motion'
import {
  resolveStatusBackground, statusTextClass, statusTimeLabel, STATUS_REACTIONS,
} from '../utils/status'

/**
 * Phase 7 — Status viewer redesign.
 * Calm stage, clear progress, pause that actually resumes where it left
 * off, quick reactions + reply for other people, and an honest own-status
 * footer (views, no reply-to-yourself). Focus trap / Escape / arrows /
 * Space behaviour from Phase 5–6 is preserved.
 */

const DURATIONS: Record<string, number> = { video: 15000, audio: 30000 }
const DEFAULT_DURATION = 5000

export function StatusViewer({ statuses, startIndex, onClose }: {
  statuses: any[]; startIndex: number; onClose: () => void
}) {
  const [idx, setIdx] = useState(startIndex)
  const [paused, setPaused] = useState(
    () => typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  )
  const [progress, setProgress] = useState(0)
  const [reply, setReply] = useState('')
  const [replyState, setReplyState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [sentReaction, setSentReaction] = useState<string | null>(null)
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
  useFocusTrap(dialogRef, !!cur, 'container')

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

  // Reset per-status state when moving.
  useEffect(() => {
    elapsedRef.current = 0
    setProgress(0)
    setReply('')
    setReplyState('idle')
    setSentReaction(null)
  }, [idx])

  // Progress timer: pause/resume keeps elapsed time instead of restarting.
  useEffect(() => {
    if (!cur || paused) return
    const duration = DURATIONS[cur.media_type] || DEFAULT_DURATION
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
  }, [idx, cur, paused, goNext])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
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

  const sendMessage = async (text: string) => {
    const c = await convApi.create({ participant_id: cur.user_id })
    const cid = c?.data?.id
    if (!cid) throw new Error('no conversation')
    await msgApi.send(cid, { content: text })
  }

  const sendReply = async () => {
    const t = reply.trim()
    if (!t || !cur || replyState === 'sending') return
    setReplyState('sending')
    try {
      await sendMessage(t)
      setReply('')
      setReplyState('sent')
    } catch { setReplyState('error') }
  }

  const sendReaction = async (emoji: string, label: string) => {
    if (!cur || cur.is_own || replyState === 'sending') return
    setReplyState('sending')
    try {
      await sendMessage(emoji)
      setSentReaction(label)
      setReplyState('sent')
    } catch { setReplyState('error') }
  }

  if (!cur) return null
  const name = cur.display_name || cur.username || 'Someone'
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
            swipeRef.current = { x: e.clientX, y: e.clientY, t: performance.now() }
            swipeConsumed.current = false
            wasPaused.current = paused
            if (holdTimer.current) clearTimeout(holdTimer.current)
            holdTimer.current = setTimeout(() => { holding.current = true; setPaused(true) }, 220)
          }}
          onPointerUp={(e) => {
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
          onClick={() => { if (!swipeConsumed.current) setPaused((p) => !p); swipeConsumed.current = false }}
          title={paused ? 'Tap to play, hold to pause, swipe for next or previous person, swipe down to close' : 'Tap to pause, hold to pause, swipe for next or previous person, swipe down to close'}
        >
          {isText ? (
            <p className={`status-stage-text ${statusTextClass(cur.content)}`}>{cur.content}</p>
          ) : cur.media_type === 'image' ? (
            <img
              src={cur.media_url}
              alt={cur.caption || `Status photo from ${name}`}
              className="status-stage-media"
            />
          ) : cur.media_type === 'audio' ? (
            <div className="status-stage-audio" onClick={(e) => e.stopPropagation()}>
              <span className="status-audio-icon"><Mic className="w-8 h-8" aria-hidden="true" /></span>
              <p className="status-audio-label">Voice status from {cur.is_own ? 'you' : name}</p>
              <audio src={cur.media_url} controls autoPlay={!paused} aria-label={`Voice status from ${name}`} />
            </div>
          ) : (
            <video
              src={cur.media_url}
              controls
              autoPlay={!paused}
              playsInline
              aria-label={`Status video from ${name}`}
              className="status-stage-media"
              onClick={(e) => e.stopPropagation()}
            />
          )}
          {!isText && cur.caption && (
            <p className="status-stage-caption">{cur.caption}</p>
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
            {sentReaction ? `${sentReaction} reaction sent` : 'Reply sent'}
          </p>
        )}
        {replyState === 'error' && (
          <p role="alert" className="status-reply-note status-reply-err">
            Could not send. Check your connection and try again.
          </p>
        )}
        {cur.is_own ? (
          <p className="status-own-foot">
            <Eye className="w-4 h-4" aria-hidden="true" />
            {(cur.view_count ?? 0) === 0
              ? 'No views yet — views appear here and in My status.'
              : `${cur.view_count} ${cur.view_count === 1 ? 'person has' : 'people have'} seen this.`}
          </p>
        ) : (
          <>
            <div className="status-reactions" role="group" aria-label="React to this status">
              {STATUS_REACTIONS.map(({ emoji, label }) => (
                <button
                  key={label}
                  aria-label={`React with ${label}`}
                  title={label}
                  disabled={replyState === 'sending'}
                  onClick={() => void sendReaction(emoji, label)}
                  className={`status-reaction${sentReaction === label ? ' status-reaction-sent' : ''}`}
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
