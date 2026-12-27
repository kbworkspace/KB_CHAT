import { useState, useEffect, useRef, useCallback } from 'react'
import {
  ArrowLeft, Download, ChevronLeft, ChevronRight, Share2,
  Loader2, ImageOff, Forward, MoreVertical, Bookmark, Info, Link2,
  Play, Pause, Volume2, VolumeX, Maximize, SmilePlus, Reply,
  Pencil, Star, MessageSquare, Sparkles, Trash2,
} from 'lucide-react'
import { clampPan, pageSwipeDecision } from '../utils/motion'
import { useEscapeKey } from '../hooks/useDismiss'
import './phase35-media-viewer.css'
import { MediaEditor } from './MediaEditor'
import { downloadAttachment, withRetryParam, formatMediaSize, fetchMediaSize } from '../utils/mediaActions'
import { AiEditPanel, type AiEditResult } from './AiEditPanel'
import { getAccessToken } from '../services/session'

export interface ViewerMedia {
  url: string
  name: string
  type?: string
  caption?: string
  sender?: string
  time?: string
  /** Full "21 December, 8:29 PM" label for the top bar. */
  dateLabel?: string
  noDownload?: boolean
  msgId?: number
  reactionSummary?: string
  isOwn?: boolean
  attachmentId?: number
  /** Phase 37.1: real byte size for Details; conversation for nav. */
  size?: number
  conversationId?: number
  senderId?: number
  myReactions?: string[]
}

const MORE_REACTIONS = ['👍','❤️','😂','😮','😢','🙏','🔥','👏','🎉','😍','🤔','👌','💯','🥰','😎','🫡','🌟','💪','🙌','😴','🤯','🥳','😇','🕊️']
const SPEEDS = [0.5, 1, 1.5, 2]

function fmtClock(sec: number) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  const s = Math.floor(sec)
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  const mm = h > 0 ? String(m % 60).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Phase 35 — chat photo/video viewer frame.
 * Black immersive stage, media contain (never cropped), WhatsApp-style
 * chrome in Kronizen design: top bar (back, sender + date, download,
 * forward, overflow), tap toggles chrome, bottom Reply pill + quick
 * reactions, custom video controls (seek/speed/mute/fullscreen).
 * View-once media keeps no download/share/forward/save. Add-to-status /
 * highlight is intentionally absent: highlights only accept status
 * items, so there is no honest action to offer here.
 */
export function Lightbox({ images, startIndex, onClose, onReply, onReact, onForward, onSave, isSaved, onShowInChat, onDelete, onAskAI, onSendEdited, onEditWithAI, onLoadConversationMedia }: {
  images: ViewerMedia[],
  startIndex: number,
  onClose: () => void,
  // Phase 37.1: callbacks receive the DISPLAYED item, so navigating to
  // media whose message is not loaded in the chat list still replies /
  // reacts / asks about the right message + attachment.
  onReply?: (item: ViewerMedia) => void,
  onReact?: (item: ViewerMedia, emoji: string) => void,
  onForward?: (item: ViewerMedia) => void,
  onSave?: (item: ViewerMedia) => void,
  isSaved?: (msgId: number) => boolean,
  onShowInChat?: (item: ViewerMedia) => void,
  onDelete?: (item: ViewerMedia) => void,
  onAskAI?: (item: ViewerMedia, question?: string) => Promise<string>,
  onSendEdited?: (file: File) => Promise<void>,
  onEditWithAI?: (item: ViewerMedia, payload: { mode: string; prompt?: string; preset?: string; seed?: number }) => Promise<AiEditResult>,
  /** Phase 37.1: fetch ALL media in the conversation for prev/next. */
  onLoadConversationMedia?: (conversationId: number) => Promise<ViewerMedia[]>,
}) {
  // Phase 37.1: starts as the tapped message's media, then widens to
  // every photo/video in the conversation (view-once never widens).
  const [items, setItems] = useState<ViewerMedia[]>(images)
  const [idx, setIdx] = useState(startIndex)
  const [zoom, setZoom] = useState(1)
  const [mediaState, setMediaState] = useState<'loading'|'ready'|'error'>('loading')
  const [retryNonce, setRetryNonce] = useState(0)
  const [chrome, setChrome] = useState(true)
  const [menuOpen, setMenuOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [aiEditOpen, setAiEditOpen] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const [askState, setAskState] = useState<'idle'|'loading'|'done'|'error'>('idle')
  const [askText, setAskText] = useState('')
  const [askQuestion, setAskQuestion] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  // Phase 37.1 Details: real dimensions from the loaded media, size from
  // attachment metadata, backfilled by HEAD when metadata is missing.
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null)
  const [sizeBackfill, setSizeBackfill] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [downloadFailed, setDownloadFailed] = useState(false)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [origin, setOrigin] = useState('50% 50%')
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const tapTimerRef = useRef<number | null>(null)
  const lastTouchTapRef = useRef(0)

  // Video state
  const [playing, setPlaying] = useState(false)
  const [vTime, setVTime] = useState(0)
  const [vDur, setVDur] = useState(0)
  const [muted, setMuted] = useState(false)
  const [speed, setSpeed] = useState(1)

  const cur = items[idx]
  const multi = items.length > 1
  const isVideo = cur ? /\.(mp4|webm|mov|avi|mkv)$/i.test(cur.name) || cur.type?.startsWith('video') : false
  const isPdf = cur ? !isVideo && (/\.pdf$/i.test(cur.name) || (cur.type || '').includes('pdf')) : false
  const restricted = !!cur?.noDownload // view-once: no download/share/forward/save
  const msgId = cur?.msgId
  const canAct = msgId != null

  const handleClose = useCallback(() => {
    if (history.state?.viewer) history.back()
    else onClose()
  }, [onClose])

  useEffect(() => {
    const start = images[startIndex]
    const convId = start?.conversationId
    if (!convId || start?.noDownload || !onLoadConversationMedia) return
    let cancelled = false
    onLoadConversationMedia(convId)
      .then((all) => {
        if (cancelled || !all?.length) return
        const found = all.findIndex(
          (m) => m.attachmentId != null && m.attachmentId === start.attachmentId,
        )
        if (found < 0) return // keep tapped message's media; never lose place
        // Preserve the tapped item's richer meta (caption/reactions).
        const merged = all.map((m, i) => (i === found ? { ...m, ...start } : m))
        setItems(merged)
        setIdx(found)
      })
      .catch(() => { /* navigation stays within the message — honest */ })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Reset per-item state; lock body scroll while open.
  useEffect(() => {
    setZoom(1); setPan({ x: 0, y: 0 }); setOrigin('50% 50%')
    setMediaState('loading'); setChrome(true)
    setMenuOpen(false); setPickerOpen(false); setDetailsOpen(false); setMoreOpen(false); setEditorOpen(false); setAiEditOpen(false); setAskOpen(false); setConfirmDelete(false); setNotice(null)
    setPlaying(false); setVTime(0); setVDur(0); setSpeed(1)
    setDims(null); setSizeBackfill(null)
  }, [idx])
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])
  useEffect(() => () => { if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current) }, [])

  // Browser back closes the viewer (one layer).
  useEffect(() => {
    history.pushState({ viewer: true, idx: startIndex }, '', `#viewer-${startIndex}`)
    const onPop = () => onClose()
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (history.state?.viewer) history.back()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Inner layers consume Escape first (shared stack, capture phase).
  useEscapeKey(() => setPickerOpen(false), pickerOpen)
  useEscapeKey(() => setMenuOpen(false), menuOpen)
  useEscapeKey(() => setDetailsOpen(false), detailsOpen)
  useEscapeKey(() => setAskOpen(false), askOpen)
  useEscapeKey(() => setConfirmDelete(false), confirmDelete)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pickerOpen || menuOpen || detailsOpen || askOpen || confirmDelete || editorOpen || aiEditOpen) return // inner layer handled it
        handleClose()
      }
      if (e.key === 'ArrowLeft') setIdx(i => (i - 1 + items.length) % items.length)
      if (e.key === 'ArrowRight') setIdx(i => (i + 1) % items.length)
      if (e.key === ' ' && isVideo) {
        e.preventDefault()
        togglePlay()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items.length, handleClose, pickerOpen, menuOpen, detailsOpen, askOpen, confirmDelete, editorOpen, aiEditOpen, isVideo, playing])

  // Auto-hide chrome while a video is playing.
  useEffect(() => {
    if (!isVideo || !playing || !chrome || menuOpen || pickerOpen) return
    const t = window.setTimeout(() => setChrome(false), 3000)
    return () => window.clearTimeout(t)
  }, [isVideo, playing, chrome, menuOpen, pickerOpen])

  useEffect(() => {
    if (!detailsOpen || !cur || formatMediaSize(cur.size)) return
    let cancelled = false
    fetchMediaSize(cur.url, getAccessToken()).then((n) => {
      if (!cancelled && n) setSizeBackfill(n)
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailsOpen, idx])

  const togglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) { void v.play().catch(() => {}) } else v.pause()
  }

  // Single tap toggles chrome; delayed so double-tap zoom wins on photos.
  const scheduleChromeToggle = () => {
    if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current)
    tapTimerRef.current = window.setTimeout(() => {
      tapTimerRef.current = null
      setChrome(c => !c)
      setMenuOpen(false); setPickerOpen(false)
    }, 280)
  }
  const cancelChromeToggle = () => {
    if (tapTimerRef.current) { window.clearTimeout(tapTimerRef.current); tapTimerRef.current = null }
  }

  // Touch: pinch zoom, pan while zoomed, swipe between media, swipe-down close.
  const lastDistRef = useRef<number | null>(null)
  const lastMidRef = useRef<{ x: number; y: number } | null>(null)
  const swipeStartRef = useRef<{ x: number; y: number; t: number } | null>(null)
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      swipeStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now() }
      if (zoom > 1) panStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, panX: pan.x, panY: pan.y }
    } else {
      swipeStartRef.current = null
      panStartRef.current = null
      cancelChromeToggle()
    }
  }
  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && !isVideo && !isPdf) {
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY)
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
      setOrigin(`${(midX / window.innerWidth) * 100}% ${(midY / window.innerHeight) * 100}%`)
      // Two-finger pan: moving both fingers drags the zoomed photo.
      if (lastMidRef.current && zoom > 1) {
        const dx = midX - lastMidRef.current.x
        const dy = midY - lastMidRef.current.y
        if (dx || dy) setPan(prev => clampPan({ x: prev.x + dx, y: prev.y + dy }, zoom, { width: window.innerWidth, height: window.innerHeight }))
      }
      lastMidRef.current = { x: midX, y: midY }
      if (lastDistRef.current !== null) {
        const delta = dist - lastDistRef.current
        if (Math.abs(delta) > 4) {
          setZoom(z => {
            const next = Math.min(4, Math.max(1, z + delta * 0.01))
            if (next <= 1) setPan({ x: 0, y: 0 })
            return next
          })
          lastDistRef.current = dist
        }
      } else {
        lastDistRef.current = dist
      }
      return
    }
    if (e.touches.length === 1 && zoom > 1 && panStartRef.current) {
      const p = panStartRef.current
      setPan(clampPan(
        { x: p.panX + (e.touches[0].clientX - p.x), y: p.panY + (e.touches[0].clientY - p.y) },
        zoom,
        { width: window.innerWidth, height: window.innerHeight },
      ))
    }
  }
  const handleTouchEnd = (e: React.TouchEvent) => {
    lastDistRef.current = null
    lastMidRef.current = null
    panStartRef.current = null
    const s = swipeStartRef.current
    swipeStartRef.current = null
    if (!s || e.changedTouches.length === 0) return
    if ((e.target as HTMLElement).closest('button, a, input, [role="menu"], [data-kz35-chrome]')) return
    const dx = e.changedTouches[0].clientX - s.x
    const dy = e.changedTouches[0].clientY - s.y
    if (zoom > 1 && Math.hypot(dx, dy) >= 12) return
    const page = multi && zoom <= 1 ? pageSwipeDecision(dx, dy, performance.now() - s.t) : null
    if (page) {
      cancelChromeToggle()
      setIdx(i => (i + (page === 'next' ? 1 : -1) + items.length) % items.length)
      return
    }
    if (zoom <= 1 && dy > 100 && Math.abs(dy) > Math.abs(dx) * 1.4) { handleClose(); return }
    if (Math.hypot(dx, dy) < 12) {
      const now = performance.now()
      if (!isVideo && !isPdf && now - lastTouchTapRef.current < 320) {
        // Double-tap focal zoom.
        lastTouchTapRef.current = 0
        cancelChromeToggle()
        if (zoom > 1) {
          setZoom(1); setPan({ x: 0, y: 0 }); setOrigin('50% 50%')
        } else {
          setOrigin(`${(e.changedTouches[0].clientX / window.innerWidth) * 100}% ${(e.changedTouches[0].clientY / window.innerHeight) * 100}%`)
          setZoom(2)
        }
      } else {
        lastTouchTapRef.current = now
        scheduleChromeToggle()
      }
    }
  }

  if (!cur) return null

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ url: cur.url, title: cur.name })
      else await navigator.clipboard.writeText(cur.url)
    } catch { /* user dismissed */ }
  }
  const doDownload = async () => {
    setDownloadFailed(false)
    setNotice('Saving…')
    const result = await downloadAttachment(
      cur.attachmentId, withRetryParam(cur.url, retryNonce), cur.name, cur.type, getAccessToken(),
      { onProgress: (pct) => setNotice(pct == null ? 'Saving…' : `Saving… ${pct}%`) },
    )
    setNotice(
      result === 'gallery' ? 'Saved to gallery'
      : result === 'shared' ? 'Choose “Save to gallery” in the share sheet'
      : result === 'saved' ? 'Download started — check your Downloads'
      : result === 'cancelled' ? 'Save cancelled'
      : 'Could not save — tap Retry',
    )
    setDownloadFailed(result === 'failed')
    if (result !== 'failed') window.setTimeout(() => setNotice(null), 3200)
  }
  const askAI = async (question?: string) => {
    if (!canAct || !onAskAI) return
    setAskOpen(true); setAskState('loading'); setAskText('')
    try {
      const text = await onAskAI(cur, question?.trim() || undefined)
      setAskText(text); setAskState('done')
    } catch (e: any) {
      const detail = e?.response?.data?.detail || e?.response?.data?.message
      setAskText(typeof detail === 'string' && detail.trim() ? detail : 'Kronizen AI could not view this image right now. Please try again.')
      setAskState('error')
    }
  }
  const react = (emoji: string) => {
    if (canAct && onReact) onReact(cur, emoji)
    setPickerOpen(false)
  }
  const cycleSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]
    setSpeed(next)
    if (videoRef.current) videoRef.current.playbackRate = next
  }
  const goFullscreen = () => {
    const el = rootRef.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void el.requestFullscreen?.().catch(() => {})
  }

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${isVideo ? 'Video' : isPdf ? 'PDF' : 'Photo'} viewer${cur.sender ? ` from ${cur.sender}` : ''}`}
      className="kz35-viewer fixed inset-0 z-50 flex flex-col min-h-0"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Top bar */}
      <div
        data-kz35-chrome
        className={`kz35-chrome kz35-topbar absolute inset-x-0 top-0 z-20 flex items-center gap-1 px-2 pt-[max(8px,env(safe-area-inset-top))] pb-3 text-white ${chrome ? '' : 'kz35-chrome-hidden kz35-top-hidden'}`}
      >
        <button onClick={handleClose} className="kz35-icon-btn" aria-label="Back">
          <ArrowLeft className="w-6 h-6" />
        </button>
        <div className="flex-1 min-w-0 px-1">
          <p className="font-semibold truncate leading-tight">{cur.sender || cur.name}</p>
          <p className="text-xs text-white/70 truncate leading-tight">
            {cur.dateLabel || cur.time || ''}
            {multi ? `${cur.dateLabel || cur.time ? ' · ' : ''}${idx + 1}/${items.length}` : ''}
          </p>
        </div>
        {!restricted && (
          <button onClick={() => void doDownload()} className="kz35-icon-btn" aria-label="Download">
            <Download className="w-5 h-5" />
          </button>
        )}
        {!restricted && canAct && onForward && (
          <button
            onClick={() => { onForward(cur); handleClose() }}
            className="kz35-icon-btn"
            aria-label="Forward"
          >
            <Forward className="w-5 h-5" />
          </button>
        )}
        <div className="relative shrink-0">
          <button
            onClick={() => { setMenuOpen(o => !o); setPickerOpen(false) }}
            className="kz35-icon-btn"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <MoreVertical className="w-5 h-5" />
          </button>
          {menuOpen && (
            <div role="menu" aria-label="Media options" className="kz35-menu absolute right-0 top-full mt-1 w-60 py-1 z-30">
              {!restricted && !isVideo && !isPdf && (
                <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); setEditorOpen(true) }}>
                  <Pencil className="w-4 h-4" /> Edit
                </button>
              )}
              {!restricted && !isVideo && !isPdf && canAct && onEditWithAI && (
                <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); setAiEditOpen(true) }}>
                  <Sparkles className="w-4 h-4" /> Edit with AI
                </button>
              )}
              {!restricted && (
                <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); void share() }}>
                  <Share2 className="w-4 h-4" /> Share
                </button>
              )}
              {!restricted && canAct && onSave && (
                <button role="menuitem" className="kz35-menu-item" aria-pressed={!!isSaved?.(msgId)} onClick={() => { onSave(cur); setMenuOpen(false) }}>
                  <Star className={`w-4 h-4 ${isSaved?.(msgId) ? 'kz36-star-on' : ''}`} /> {isSaved?.(msgId) ? 'Unstar' : 'Star'}
                </button>
              )}
              {canAct && onShowInChat && (
                <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); onShowInChat(cur); handleClose() }}>
                  <MessageSquare className="w-4 h-4" /> Show in chat
                </button>
              )}
              {!restricted && !isPdf && canAct && onAskAI && (
                <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); void askAI() }}>
                  <Sparkles className="w-4 h-4" /> Ask Kronizen AI
                </button>
              )}
              <button role="menuitem" className="kz35-menu-item" aria-expanded={moreOpen} onClick={() => setMoreOpen(o => !o)}>
                <MoreVertical className="w-4 h-4" /> More <ChevronRight className="w-4 h-4 ml-auto" />
              </button>
              {moreOpen && (
                <>
                  <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); setDetailsOpen(true) }}>
                    <Info className="w-4 h-4" /> Details
                  </button>
                  {!restricted && (
                    <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); void navigator.clipboard?.writeText(cur.url).then(() => setNotice('Link copied')).catch(() => setNotice('Copy failed')); window.setTimeout(() => setNotice(null), 2600) }}>
                      <Link2 className="w-4 h-4" /> Copy link
                    </button>
                  )}
                  {!restricted && canAct && onForward && (
                    <button role="menuitem" className="kz35-menu-item" onClick={() => { setMenuOpen(false); onForward(cur); handleClose() }}>
                      <Forward className="w-4 h-4" /> Forward
                    </button>
                  )}
                  {cur.isOwn && canAct && onDelete && (
                    <button role="menuitem" className="kz35-menu-item kz36-menu-danger" onClick={() => { setMenuOpen(false); setConfirmDelete(true) }}>
                      <Trash2 className="w-4 h-4" /> Delete
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Stage */}
      <div
        className="flex-1 flex items-center justify-center relative overflow-hidden min-h-0 min-w-0 w-full"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, a, input, [role="menu"]')) return
          if (performance.now() - lastTouchTapRef.current < 500) return // touch already handled
          scheduleChromeToggle()
        }}
        onDoubleClick={(e) => {
          if (isVideo || isPdf) return
          cancelChromeToggle()
          if (zoom > 1) { setZoom(1); setPan({ x: 0, y: 0 }); setOrigin('50% 50%') }
          else {
            setOrigin(`${(e.clientX / window.innerWidth) * 100}% ${(e.clientY / window.innerHeight) * 100}%`)
            setZoom(2)
          }
        }}
      >
        {multi && zoom <= 1 && (
          <button onClick={() => setIdx(i => (i - 1 + items.length) % items.length)} className="kz37-nav-btn left-2" aria-label="Previous media">
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}
        {mediaState === 'loading' && !isPdf && (
          <span className="absolute inset-0 flex items-center justify-center text-white/70 z-10 pointer-events-none" aria-label="Loading media">
            <Loader2 className="w-8 h-8 animate-spin" />
          </span>
        )}
        {mediaState === 'error' ? (
          <div className="flex flex-col items-center gap-2 text-white/80 text-sm px-6 text-center">
            <ImageOff className="w-8 h-8 opacity-70" />
            <p>Couldn't load this {isVideo ? 'video' : 'image'}.</p>
            <button onClick={() => { setMediaState('loading'); setRetryNonce(n => n + 1) }} className="min-h-[44px] px-4 rounded-full bg-white/10 hover:bg-white/20 font-medium">Retry</button>
          </div>
        ) : isVideo ? (
          <>
            <video
              key={retryNonce}
              ref={videoRef}
              src={withRetryParam(cur.url, retryNonce)}
              autoPlay
              playsInline
              muted={muted}
              onLoadedMetadata={(e) => { setVDur(e.currentTarget.duration || 0); e.currentTarget.playbackRate = speed; if (e.currentTarget.videoWidth) setDims({ w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight }) }}
              onLoadedData={() => setMediaState('ready')}
              onError={() => setMediaState('error')}
              onPlay={() => setPlaying(true)}
              onPause={() => { setPlaying(false); setChrome(true) }}
              onEnded={() => { setPlaying(false); setChrome(true) }}
              onTimeUpdate={(e) => setVTime(e.currentTarget.currentTime)}
              className="w-full h-full min-w-0 bg-black object-contain"
              controlsList={restricted ? 'nodownload' : undefined}
              onContextMenu={restricted ? (e) => e.preventDefault() : undefined}
            />
            {!playing && mediaState === 'ready' && (
              <button onClick={togglePlay} className="kz35-center-play absolute z-10" aria-label="Play video">
                <Play className="w-9 h-9 translate-x-0.5" fill="currentColor" />
              </button>
            )}
          </>
        ) : isPdf ? (
          <iframe src={cur.url} title={cur.name} className="w-full max-w-3xl h-full min-w-0 bg-white" />
        ) : (
          <img
            key={retryNonce}
            src={withRetryParam(cur.url, retryNonce)}
            alt={cur.caption || cur.name}
            onLoad={(e) => { setMediaState('ready'); if (e.currentTarget.naturalWidth) setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }) }}
            onError={() => setMediaState('error')}
            title="Double-tap toggles zoom. Drag to pan while zoomed."
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: origin }}
            className="max-w-full max-h-full min-w-0 object-contain transition-transform select-none"
            draggable={false}
            onContextMenu={restricted ? (e) => e.preventDefault() : undefined}
          />
        )}
        {multi && zoom <= 1 && (
          <button onClick={() => setIdx(i => (i + 1) % items.length)} className="kz37-nav-btn right-2" aria-label="Next media">
            <ChevronRight className="w-6 h-6" />
          </button>
        )}

        {detailsOpen && (
          <div data-kz35-chrome className="kz37-sheet-wrap" onClick={() => setDetailsOpen(false)}>
          <div className="kz35-menu kz37-sheet" role="dialog" aria-label="Media details" onClick={e => e.stopPropagation()}>
            <p className="font-semibold mb-2">Details</p>
            <dl className="space-y-1.5 text-white/85">
              {cur.sender && <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">From</dt><dd className="min-w-0 break-words">{cur.sender}</dd></div>}
              {(cur.dateLabel || cur.time) && <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">Sent</dt><dd>{cur.dateLabel || cur.time}</dd></div>}
              <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">Type</dt><dd>{isVideo ? 'Video' : isPdf ? 'PDF' : 'Photo'}{cur.type ? ` · ${cur.type}` : ''}</dd></div>
              <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">Size</dt><dd>{formatMediaSize(cur.size) || formatMediaSize(sizeBackfill) || 'Unknown'}</dd></div>
              {dims && <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">Dimensions</dt><dd>{dims.w} × {dims.h}</dd></div>}
              <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">File</dt><dd className="min-w-0 break-all">{cur.name}</dd></div>
              {cur.caption && <div className="flex gap-2"><dt className="text-white/50 w-24 shrink-0">Caption</dt><dd className="min-w-0 break-words">{cur.caption}</dd></div>}
              {restricted && <p className="text-white/60 pt-1">View-once media — download and sharing are off.</p>}
            </dl>
            <button onClick={() => setDetailsOpen(false)} className="mt-3 min-h-[44px] w-full rounded-full bg-white/10 hover:bg-white/20 font-medium">Close</button>
          </div>
          </div>
        )}
      </div>

      {notice && (
        <p role="status" className="absolute left-1/2 top-[max(72px,env(safe-area-inset-top))] z-40 -translate-x-1/2 rounded-full bg-white/15 backdrop-blur px-4 py-2 text-sm font-medium">{notice}{downloadFailed && (
          <button type="button" onClick={() => void doDownload()} className="ml-2 underline font-semibold min-h-[44px] px-2">Retry</button>
        )}</p>
      )}
      {editorOpen && !restricted && !isVideo && !isPdf && (
        <MediaEditor url={withRetryParam(cur.url, retryNonce)} name={cur.name} onClose={() => setEditorOpen(false)} onSendEdited={onSendEdited} />
      )}
      {aiEditOpen && !restricted && !isVideo && !isPdf && canAct && onEditWithAI && (
        <AiEditPanel
          originalUrl={withRetryParam(cur.url, retryNonce)}
          name={cur.name}
          onClose={() => setAiEditOpen(false)}
          onEditWithAI={(payload) => onEditWithAI(cur, payload)}
          onSendEdited={onSendEdited}
        />
      )}
      {askOpen && (
        <div data-kz35-chrome className="kz37-sheet-wrap" onClick={() => setAskOpen(false)}>
        <div className="kz35-menu kz37-sheet" role="dialog" aria-label="Ask Kronizen AI" onClick={e => e.stopPropagation()}>
          <p className="font-semibold mb-2 flex items-center gap-2"><Sparkles className="w-4 h-4" /> Ask Kronizen AI</p>
          {askState === 'loading' ? (
            <p className="flex items-center gap-2 text-white/80"><Loader2 className="w-5 h-5 animate-spin" /> Looking at this {isVideo ? 'video' : 'image'}…</p>
          ) : (
            <p className="whitespace-pre-wrap break-words text-white/90">{askText}</p>
          )}
          <div className="flex gap-2 mt-3">
            <input
              value={askQuestion}
              onChange={e => setAskQuestion(e.target.value.slice(0, 500))}
              placeholder="Ask about this image…"
              aria-label="Ask about this image"
              className="kz36-editor-text flex-1 min-w-0"
              onKeyDown={e => { if (e.key === 'Enter' && askQuestion.trim()) void askAI(askQuestion) }}
            />
            <button onClick={() => askQuestion.trim() && void askAI(askQuestion)} disabled={askState === 'loading' || !askQuestion.trim()} className="kz36-action-btn !flex-none px-4">Ask</button>
          </div>
          <button onClick={() => setAskOpen(false)} className="mt-3 min-h-[44px] w-full rounded-full bg-white/10 hover:bg-white/20 font-medium">Close</button>
        </div>
        </div>
      )}
      {confirmDelete && (
        <div data-kz35-chrome className="kz37-sheet-wrap">
        <div className="kz35-menu kz37-sheet" role="alertdialog" aria-label="Delete this message">
          <p className="font-semibold mb-1">Delete this message?</p>
          <p className="text-white/75">This deletes the {isVideo ? 'video' : 'photo'} message for everyone in this chat.</p>
          <div className="flex gap-2 mt-4">
            <button autoFocus onClick={() => setConfirmDelete(false)} className="kz36-action-btn">Cancel</button>
            <button onClick={() => { setConfirmDelete(false); if (canAct && onDelete) { onDelete(cur); handleClose() } }} className="kz36-action-btn kz36-menu-danger">Delete</button>
          </div>
        </div>
        </div>
      )}

      {/* Bottom chrome: caption, video seek, reply + reactions */}
      <div
        data-kz35-chrome
        className={`kz35-chrome kz35-bottombar absolute inset-x-0 bottom-0 z-20 px-3 pt-6 pb-[max(12px,env(safe-area-inset-bottom))] text-white ${chrome ? '' : 'kz35-chrome-hidden kz35-bottom-hidden'}`}
      >
        {cur.caption && (
          <p className="text-sm text-white/95 whitespace-pre-wrap break-words text-center px-2 pb-2 max-h-24 overflow-y-auto">{cur.caption}</p>
        )}
        {isVideo && mediaState !== 'error' && (
          <div className="flex items-center gap-1 sm:gap-2 pb-1">
            <button onClick={togglePlay} className="kz35-icon-btn" aria-label={playing ? 'Pause video' : 'Play video'}>
              {playing ? <Pause className="w-5 h-5" fill="currentColor" /> : <Play className="w-5 h-5" fill="currentColor" />}
            </button>
            <span className="text-xs tabular-nums text-white/85 shrink-0">{fmtClock(vTime)}</span>
            <input
              type="range"
              min={0}
              max={vDur || 0}
              step={0.1}
              value={Math.min(vTime, vDur || 0)}
              aria-label="Seek"
              className="kz35-seek flex-1 min-w-0"
              onChange={(e) => {
                const t = Number(e.target.value)
                setVTime(t)
                if (videoRef.current) videoRef.current.currentTime = t
              }}
            />
            <span className="text-xs tabular-nums text-white/85 shrink-0">{fmtClock(vDur)}</span>
            <button onClick={cycleSpeed} className="kz35-icon-btn text-sm font-semibold tabular-nums" aria-label={`Playback speed ${speed}x, tap to change`}>
              {speed}x
            </button>
            <button
              onClick={() => setMuted(m => !m)}
              className="kz35-icon-btn hidden sm:flex"
              aria-label={muted ? 'Unmute video' : 'Mute video'}
            >
              {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
            </button>
            <button onClick={goFullscreen} className="kz35-icon-btn hidden sm:flex" aria-label="Full screen">
              <Maximize className="w-5 h-5" />
            </button>
          </div>
        )}
        {multi && (
          <>
            <p className="kz37-counter" aria-live="polite">{idx + 1} of {items.length}</p>
            <div className="kz37-thumbs" aria-label="Media in this chat">
              {items.map((m, i) => {
                const thumbVideo = /\.(mp4|webm|mov|avi|mkv)$/i.test(m.name) || m.type?.startsWith('video')
                return (
                  <button
                    key={`${m.url}-${i}`}
                    onClick={() => setIdx(i)}
                    aria-label={`Go to media ${i + 1} of ${items.length}`}
                    aria-current={i === idx}
                    className={`kz37-thumb ${i === idx ? 'kz37-thumb-on' : ''}`}
                  >
                    {thumbVideo ? <Play className="w-5 h-5" fill="currentColor" /> : <img src={m.url} alt="" loading="lazy" draggable={false} />}
                  </button>
                )
              })}
            </div>
          </>
        )}
        {canAct && (onReply || onReact) && (
          <div className="relative">
            {cur.reactionSummary && (
              <p className="absolute -top-9 right-1 rounded-full bg-white/15 backdrop-blur px-2.5 py-1 text-sm" aria-label={`Reactions: ${cur.reactionSummary}`}>
                {cur.reactionSummary}
              </p>
            )}
            {pickerOpen && onReact && (
              <div
                role="dialog"
                aria-label="Choose a reaction"
                className="kz35-menu absolute bottom-full right-0 mb-2 grid grid-cols-6 gap-0.5 p-2 z-30"
              >
                {MORE_REACTIONS.map(e => (
                  <button key={e} aria-label={`React ${e}`} onClick={() => react(e)} className="kz35-react-btn text-[22px]">{e}</button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              {onReply ? (
                <button
                  onClick={() => { onReply(cur); handleClose() }}
                  className="kz35-reply-pill"
                  aria-label={`Reply to ${cur.sender || 'this message'}`}
                >
                  <Reply className="w-5 h-5 shrink-0" />
                  <span className="truncate">Reply</span>
                </button>
              ) : <span className="flex-1" />}
              {onReact && (
                <>
                  <button onClick={() => react('❤️')} className="kz35-react-btn" aria-label="React ❤️">❤️</button>
                  <button onClick={() => react('🙏')} className="kz35-react-btn" aria-label="React 🙏">🙏</button>
                  <button
                    onClick={() => { setPickerOpen(o => !o); setMenuOpen(false) }}
                    className="kz35-icon-btn !min-w-[48px] !min-h-[48px]"
                    aria-label="More reactions"
                    aria-expanded={pickerOpen}
                  >
                    <SmilePlus className="w-6 h-6" />
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
