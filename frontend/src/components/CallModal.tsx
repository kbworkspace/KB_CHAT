import { useEffect, useRef, useState } from 'react'
import { PhoneOff, Mic, MicOff, Video, VideoOff, Phone, ScreenShare, ScreenShareOff, Captions, SwitchCamera, MessageSquare, UserPlus, X, Send, Smile } from 'lucide-react'
import wsService from '../services/websocket'
import { callsApi, convApi, groupCallsApi, msgApi, uploadApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { captionsSupported, createCaptionRecognizer, fitCaption, shouldSendCaption } from '../utils/captions'
import { useFocusTrap } from '../hooks/useDismiss'
import { useChatStore } from '../store/chat'
import { useGroupCallStore } from '../store/groupCall'
import {
  appendCallChat, callChatCandidates, callPhaseLabel, findGroupConversationId,
  formatElapsed, makeCallChatMessage, sanitizeCallChatText,
  CALL_REACTIONS, callQualityLabel, classifyCallQuality, isCallReaction,
  makeFloatingReaction, pruneReactions, sampleCallStats,
  type CallQuality, type FloatingReaction,
  CALL_CHAT_LABEL, CALL_CHAT_MAX_CHARS,
  type CallChatMessage, type CallPerson, type CallPhase,
} from '../utils/calls'
import { mediaPermissionError, requestMediaStream } from '../utils/permissions'

type CallType = 'voice' | 'video'

/* ── Phase 18 shared in-call panels ────────────────────────────────────
 * Ephemeral call chat + add-participant picker, shared by the 1-1 and
 * group call screens. Inline styles (no new CSS classes this phase);
 * every target is at least 44px; Escape closes the panel, never the
 * call (capture-phase handler, panel only). */
const panelStyle: React.CSSProperties = {
  position: 'absolute', top: 72, bottom: 118, insetInlineEnd: 12, zIndex: 6,
  width: 'min(360px, calc(100vw - 24px))', display: 'flex', flexDirection: 'column',
  background: 'rgba(18,18,24,0.94)', color: '#fff', borderRadius: 20,
  border: '1px solid rgba(255,255,255,0.16)', boxShadow: '0 18px 50px rgba(0,0,0,0.5)',
  backdropFilter: 'blur(14px)', overflow: 'hidden',
}
/* Escape closes the open panel only — never the call. Capture phase +
 * stopPropagation so nothing underneath also reacts. CallModal's
 * contract stands: Escape cannot dismiss the call screen itself. */
function usePanelEscape(onClose: () => void, active = true) {
  const ref = useRef(onClose)
  ref.current = onClose
  useEffect(() => {
    if (!active) return
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      ref.current()
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [active])
}

const panelBtn: React.CSSProperties = {
  minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center',
  justifyContent: 'center', gap: 6, borderRadius: 12, border: 'none',
  background: 'rgba(255,255,255,0.12)', color: '#fff', cursor: 'pointer', fontSize: 14,
}

export function CallChatPanel({ messages, onSend, onClose }: {
  messages: CallChatMessage[]
  onSend: (text: string) => boolean
  onClose: () => void
}) {
  const [draft, setDraft] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  usePanelEscape(onClose, true)
  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages.length])
  const submit = () => {
    const text = sanitizeCallChatText(draft)
    if (!text) return
    if (onSend(text)) setDraft('')
  }
  return (
    <section style={panelStyle} role="dialog" aria-label={CALL_CHAT_LABEL}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid rgba(255,255,255,0.12)' }}>
        <h3 style={{ flex: 1, margin: 0, fontSize: 14, fontWeight: 600 }}>{CALL_CHAT_LABEL}</h3>
        <button type="button" style={panelBtn} aria-label="Close call chat" onClick={onClose}>
          <X className="w-5 h-5" aria-hidden="true" />
        </button>
      </header>
      <div ref={listRef} aria-live="polite" aria-label="Call chat messages"
        style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {messages.length === 0 && (
          <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>
            No messages yet. Anything you send here is only for this call.
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} style={{ alignSelf: m.mine ? 'flex-end' : 'flex-start', maxWidth: '85%' }}>
            {!m.mine && <p style={{ margin: '0 0 2px', fontSize: 11, opacity: 0.7 }}>{m.fromName}</p>}
            <p style={{
              margin: 0, padding: '8px 12px', borderRadius: 16, fontSize: 14,
              overflowWrap: 'anywhere', whiteSpace: 'pre-wrap',
              background: m.mine ? 'var(--accent, #6c5ce7)' : 'rgba(255,255,255,0.14)',
            }}>{m.text}</p>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, padding: 12, borderTop: '1px solid rgba(255,255,255,0.12)' }}>
        <input
          ref={inputRef}
          value={draft}
          maxLength={CALL_CHAT_MAX_CHARS}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } }}
          placeholder="Message this call…"
          aria-label="Message this call"
          style={{
            flex: 1, minHeight: 44, borderRadius: 12, border: '1px solid rgba(255,255,255,0.2)',
            background: 'rgba(255,255,255,0.08)', color: '#fff', padding: '0 12px', fontSize: 15,
          }}
        />
        <button type="button" style={{ ...panelBtn, padding: '0 14px' }} aria-label="Send call chat message"
          disabled={!sanitizeCallChatText(draft)} onClick={submit}>
          <Send className="w-5 h-5" aria-hidden="true" /> Send
        </button>
      </div>
    </section>
  )
}

export function CallInvitePicker({ title, hint, people, busyId, emptyText, onPick, onClose }: {
  title: string
  hint: string
  people: Array<CallPerson & { note?: string; disabled?: boolean }>
  busyId?: number | null
  emptyText: string
  onPick: (person: CallPerson) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  usePanelEscape(onClose, true)
  const shown = people.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <section style={panelStyle} role="dialog" aria-label={title}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderBottom: '1px solid rgba(255,255,255,0.12)' }}>
        <h3 style={{ flex: 1, margin: 0, fontSize: 15, fontWeight: 600 }}>{title}</h3>
        <button type="button" style={panelBtn} aria-label="Close add participant" onClick={onClose}>
          <X className="w-5 h-5" aria-hidden="true" />
        </button>
      </header>
      <p style={{ margin: 0, padding: '10px 12px 0', fontSize: 13, opacity: 0.8 }}>{hint}</p>
      <div style={{ padding: 12 }}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search people"
          aria-label="Search people to add"
          style={{
            width: '100%', minHeight: 44, borderRadius: 12, boxSizing: 'border-box',
            border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(255,255,255,0.08)',
            color: '#fff', padding: '0 12px', fontSize: 15,
          }}
        />
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '0 12px 12px', display: 'flex', flexDirection: 'column', gap: 4 }}>
        {shown.length === 0 && <p style={{ margin: 0, fontSize: 13, opacity: 0.75 }}>{emptyText}</p>}
        {shown.map((person) => (
          <button
            key={person.id}
            type="button"
            disabled={person.disabled || busyId != null}
            onClick={() => onPick(person)}
            aria-label={person.disabled ? `${person.name} — ${person.note || 'already in this call'}` : `Add ${person.name} to this call`}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, minHeight: 52, width: '100%',
              padding: '6px 10px', borderRadius: 14, border: 'none', textAlign: 'start',
              background: 'transparent', color: '#fff',
              cursor: person.disabled ? 'default' : 'pointer', opacity: person.disabled ? 0.55 : 1,
            }}
          >
            <span aria-hidden="true" style={{
              width: 40, height: 40, borderRadius: '50%', flexShrink: 0, overflow: 'hidden',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              background: 'rgba(255,255,255,0.16)', fontWeight: 600,
            }}>
              {person.avatar
                ? <img src={person.avatar} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                : (person.name.trim()[0]?.toUpperCase() || '?')}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{person.name}</span>
              {person.note && <span style={{ display: 'block', fontSize: 12, opacity: 0.7 }}>{person.note}</span>}
            </span>
            <span style={{ fontSize: 13, opacity: 0.85 }}>{busyId === person.id ? 'Adding…' : person.disabled ? '' : 'Add'}</span>
          </button>
        ))}
      </div>
    </section>
  )
}



/* Phase 24: in-call reactions, shared by 1-1 and group screens.
 * Ephemeral WS signals; Escape closes the picker, never the call. */
export function CallReactionsBar({ onPick, onClose }: {
  onPick: (emoji: (typeof CALL_REACTIONS)[number]) => void
  onClose: () => void
}) {
  usePanelEscape(onClose, true)
  return (
    <div className="call-reactions-bar" role="dialog" aria-label="Send a reaction">
      {CALL_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          className="call-reaction-btn"
          aria-label={`React with ${emoji}`}
          onClick={() => onPick(emoji)}
        >
          <span aria-hidden="true">{emoji}</span>
        </button>
      ))}
    </div>
  )
}

export function FloatingCallReactions({ reactions }: { reactions: FloatingReaction[] }) {
  if (reactions.length === 0) return null
  return (
    <div className="call-floating-reactions" aria-live="polite" aria-label="Call reactions">
      {reactions.map((r) => (
        <span key={r.id} className="call-floating-reaction">
          <span aria-hidden="true">{r.emoji}</span>
          <small>{r.mine ? 'You' : r.fromName}</small>
        </span>
      ))}
    </div>
  )
}

/** Prune floating reactions on a timer so they fade and unmount. */
export function useFloatingReactions() {
  const [reactions, setReactions] = useState<FloatingReaction[]>([])
  useEffect(() => {
    if (reactions.length === 0) return
    const t = setInterval(() => {
      setReactions((list) => pruneReactions(list))
    }, 600)
    return () => clearInterval(t)
  }, [reactions.length])
  const push = (r: FloatingReaction) =>
    setReactions((list) => pruneReactions([...list, r]))
  const clear = () => setReactions([])
  return { reactions, push, clear }
}

export function CallModal({ open, type, peerName, peerAvatar, isIncoming, callId, peerId, conversationId, onAccept, onReject, onEnd, onMissed }: {
  open: boolean,
  type: CallType,
  peerName: string,
  peerAvatar?: string | null,
  isIncoming?: boolean,
  callId?: number,
  peerId?: number,
  conversationId?: number | null,
  onAccept?: ()=>void,
  onReject?: ()=>void,
  onEnd: ()=>void,
  onMissed?: ()=>void
}) {
  const [micOn, setMicOn]=useState(true)
  const [camOn, setCamOn]=useState(type==='video')
  const [videoLive, setVideoLive]=useState(type==='video')
  const [elapsed, setElapsed]=useState(0)
  const [permissionError, setPermissionError]=useState<string|null>(null)
  const [notice, setNotice]=useState<string|null>(null)
  const [setupAttempt, setSetupAttempt]=useState(0)

  const [connected, setConnected]=useState(false)
  const [reconnecting, setReconnecting]=useState(false)
  const dialogRef=useRef<HTMLDivElement>(null)
  // Focus stays inside the call screen; Escape deliberately does not end
  // or reject a call (ChatPage also excludes CallModal from dismissal).
  useFocusTrap(dialogRef, open, 'container')
  const [statusText, setStatusText]=useState(isIncoming ? `Incoming ${type} call...` : 'Calling...')
  const [sharing, setSharing]=useState(false)
  // Phase 17 flip camera: which way the live camera faces.
  const [facingMode, setFacingMode]=useState<'user'|'environment'>('user')
  const [flipping, setFlipping]=useState(false)
  const [recording, setRecording]=useState(false)
  const [recElapsed, setRecElapsed]=useState(0)
  const [recBusy, setRecBusy]=useState(false)
  const [ccOn, setCcOn]=useState(false)
  const [caption, setCaption]=useState<string|null>(null)
  const ccRef=useRef(false)
  const recCtlRef=useRef<{start:()=>boolean;stop:()=>void}|null>(null)
  const lastCapSentRef=useRef(0)
  const capExpireRef=useRef<ReturnType<typeof setTimeout>|null>(null)
  const meName = useAuthStore(s=>s.user?.display_name || s.user?.username || 'Someone')
  const myId = useAuthStore(s=>s.user?.id ?? null)
  const conversations = useChatStore(s=>s.conversations)
  // Phase 18: ephemeral in-call chat + add participant.
  const [chatOpen, setChatOpen]=useState(false)
  const [chatMsgs, setChatMsgs]=useState<CallChatMessage[]>([])
  const [chatUnread, setChatUnread]=useState(0)
  const chatOpenRef=useRef(false)
  const [inviteOpen, setInviteOpen]=useState(false)
  // Phase 24: reactions + real-stats quality.
  const [reactionsOpen, setReactionsOpen]=useState(false)
  const { reactions: floatingReactions, push: pushReaction, clear: clearReactions } = useFloatingReactions()
  const [quality, setQuality]=useState<CallQuality|null>(null)
  const statsCountersRef=useRef<{lost:number;received:number}|null>(null)
  const [inviteBusyId, setInviteBusyId]=useState<number|null>(null)
  const [pendingAdd, setPendingAdd]=useState<CallPerson|null>(null)
  const mountedRef=useRef(true)
  const recCtxRef=useRef<AudioContext|null>(null)
  const recStreamRef=useRef<MediaStream|null>(null)
  const recorderRef=useRef<MediaRecorder|null>(null)
  const chunksRef=useRef<Blob[]>([])
  const canvasRef=useRef<HTMLCanvasElement|null>(null)
  const rafRef=useRef<number>(0)
  const recTimerRef=useRef<ReturnType<typeof setInterval>|null>(null)
  const recMimeRef=useRef('')
  useEffect(()=>{ mountedRef.current = true; return ()=>{ mountedRef.current = false } }, [])
  const cameraTrackRef=useRef<MediaStreamTrack|null>(null)
  const screenStreamRef=useRef<MediaStream|null>(null)
  const localRef=useRef<HTMLVideoElement>(null)
  const remoteRef=useRef<HTMLVideoElement>(null)
  const remoteAudioRef=useRef<HTMLAudioElement>(null)
  const pcRef=useRef<RTCPeerConnection|null>(null)
  const streamRef=useRef<MediaStream|null>(null)
  const pendingOfferRef=useRef<any>(null)
  // Remote ICE candidates that arrive before we have a remote description
  // cannot be added yet — buffer them and flush after setRemoteDescription.
  // (Dropped candidates = no connection; video setup is slower than audio,
  // which is why voice worked while video systematically failed.)
  const pendingIceRef=useRef<any[]>([])
  const flushIce = async () => {
    const pc = pcRef.current
    if (!pc || !pc.remoteDescription) return
    const queued = pendingIceRef.current.splice(0, 50)
    for (const c of queued) {
      try { await pc.addIceCandidate(new RTCIceCandidate(c)) } catch {}
    }
  }
  const setupDoneRef=useRef(false)
  // CRITICAL: Use ref to track caller/callee role - NEVER re-run setup when isIncoming prop changes
  const isCallerRef=useRef(!isIncoming)
  // Track whether incoming call has been accepted (callee accepted => now show hangup, not accept/reject)
  const [hasAccepted, setHasAccepted]=useState(!isIncoming)

  // Sync hasAccepted when parent marks incoming as false (accepted)
  useEffect(()=>{ if (!isIncoming) setHasAccepted(true) }, [isIncoming])

  const iceServersRef = useRef<RTCIceServer[]>([{ urls: 'stun:stun.l.google.com:19302' }])
  const refreshIntervalRef = useRef<ReturnType<typeof setInterval>|null>(null)
  const ringCtlRef = useRef<{ stop: () => void } | null>(null)
  const connectedRef = useRef(false)
  const onMissedRef = useRef(onMissed)
  onMissedRef.current = onMissed

  // Dual-tone (440+480Hz) ring, generated — no audio assets needed.
  // Callee hears full-volume 2s-on/4s-off rings; caller hears softer ringback.
  const startRinging = (pattern: 'ring' | 'ringback') => {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) return null
      const ctx = new Ctx()
      const master = ctx.createGain()
      master.gain.value = pattern === 'ring' ? 0.4 : 0.18
      master.connect(ctx.destination)
      let stopped = false
      let timer: ReturnType<typeof setTimeout> | null = null
      const burst = () => {
        if (stopped) return
        try {
          const t0 = ctx.currentTime + 0.02
          ;[440, 480].forEach(f => {
            const o = ctx.createOscillator()
            const g = ctx.createGain()
            o.type = 'sine'
            o.frequency.value = f
            g.gain.setValueAtTime(0, t0)
            g.gain.linearRampToValueAtTime(1, t0 + 0.05)
            g.gain.setValueAtTime(1, t0 + 1.8)
            g.gain.linearRampToValueAtTime(0, t0 + 2.0)
            o.connect(g); g.connect(master)
            o.start(t0); o.stop(t0 + 2.1)
          })
        } catch {}
        timer = setTimeout(burst, 4000)
      }
      // Incoming rings arrive without a user gesture: resume on first tap.
      const unlock = () => { ctx.resume().catch(() => {}) }
      window.addEventListener('pointerdown', unlock)
      ctx.resume().catch(() => {})
      burst()
      return {
        stop: () => {
          stopped = true
          if (timer) clearTimeout(timer)
          window.removeEventListener('pointerdown', unlock)
          ctx.close().catch(() => {})
        },
      }
    } catch { return null }
  }

  // Ring management: callee rings until accept, caller hears ringback until
  // connect; everything stops the moment media is up or the modal closes.
  useEffect(() => {
    if (!open) {
      ringCtlRef.current?.stop()
      ringCtlRef.current = null
      return
    }
    const wantRing = !isCallerRef.current && !hasAccepted
    const wantRingback = isCallerRef.current && !connected
    if (!wantRing && !wantRingback) {
      ringCtlRef.current?.stop()
      ringCtlRef.current = null
      return
    }
    if (ringCtlRef.current) return
    const ctl = startRinging(wantRing ? 'ring' : 'ringback')
    ringCtlRef.current = ctl
    // Phase 51: incoming call vibrates like a real phone call while it
    // rings (app open). Stops the moment the ring stops.
    let vibrateTimer: ReturnType<typeof setInterval> | null = null
    if (wantRing) {
      try { navigator.vibrate?.([400, 200, 400]) } catch {}
      vibrateTimer = setInterval(() => {
        try { navigator.vibrate?.([400, 200, 400]) } catch {}
      }, 3000)
    }
    return () => {
      ctl?.stop()
      if (vibrateTimer) clearInterval(vibrateTimer)
      try { navigator.vibrate?.(0) } catch {}
      if (ringCtlRef.current === ctl) ringCtlRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, hasAccepted, connected])

  // Unanswered ringing becomes a missed call after 45s (backend posts the
  // chat note + push on the 'missed' status).
  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => {
      if (!connectedRef.current) onMissedRef.current?.()
    }, 45000)
    return () => clearTimeout(t)
  }, [open])

  useEffect(() => { connectedRef.current = connected }, [connected])

  // timer - runs after accepted (caller immediately, callee after accept)
  useEffect(()=>{
    if (!open || !connected) return
    const t=setInterval(()=> setElapsed(e=>e+1), 1000)
    return ()=> clearInterval(t)
  }, [open, connected])

  // Phase 18 in-call chat: relayed over the existing socket as
  // `call.chat`, validated server-side against the live call row, and
  // kept only in this screen's state — closing the call discards it.
  useEffect(()=>{ chatOpenRef.current = chatOpen; if (chatOpen) setChatUnread(0) }, [chatOpen])
  usePanelEscape(()=>setPendingAdd(null), inviteOpen && !!pendingAdd)
  useEffect(()=>{
    if (!open) {
      setChatMsgs([]); setChatUnread(0); setChatOpen(false)
      setInviteOpen(false); setPendingAdd(null); setInviteBusyId(null)
      setReactionsOpen(false); clearReactions(); setQuality(null)
      statsCountersRef.current = null
      return
    }
    const onCallChat = (payload:any)=>{
      if (!payload || payload.callId !== callId) return
      if (peerId == null || payload.from_user_id !== peerId) return
      const text = sanitizeCallChatText(payload.text)
      if (!text) return
      const msg = makeCallChatMessage(peerId, payload.from_name || peerName, text, false)
      setChatMsgs(list=>appendCallChat(list, msg))
      if (!chatOpenRef.current) setChatUnread(n=>n+1)
    }
    const onCallReaction = (payload:any)=>{
      if (!payload || payload.callId !== callId) return
      if (peerId == null || payload.from_user_id !== peerId) return
      if (!isCallReaction(payload.emoji)) return
      pushReaction(makeFloatingReaction(payload.emoji, payload.from_name || peerName, false))
    }
    wsService.on('call.chat', onCallChat)
    wsService.on('call.reaction', onCallReaction)
    return ()=>{ wsService.off('call.chat', onCallChat); wsService.off('call.reaction', onCallReaction) }
  }, [open, callId, peerId, peerName]) // eslint-disable-line react-hooks/exhaustive-deps

  const sendCallChat = (text:string):boolean=>{
    if (callId == null || peerId == null) return false
    if (!wsService.isConnected()) { setNotice('You are offline — call chat needs a connection.'); return false }
    wsService.send({ type: 'call.chat', payload: { callId, to_user_id: peerId, text } })
    if (myId != null) {
      setChatMsgs(list=>appendCallChat(list, makeCallChatMessage(myId, meName, text, true)))
    }
    return true
  }

  const sendCallReaction = (emoji: (typeof CALL_REACTIONS)[number])=>{
    setReactionsOpen(false)
    if (callId == null || peerId == null) return
    if (!wsService.isConnected()) { setNotice('You are offline — reactions need a connection.'); return }
    wsService.send({ type: 'call.reaction', payload: { callId, emoji } })
    pushReaction(makeFloatingReaction(emoji, meName, true))
  }

  // Phase 24 quality: measured from real RTC stats every 4s while
  // connected; no stats -> no label (never invented).
  useEffect(()=>{
    if (!open || !connected) { setQuality(null); statsCountersRef.current = null; return }
    let cancelled = false
    const poll = async ()=>{
      const pc = pcRef.current
      if (!pc || typeof pc.getStats !== 'function') return
      try {
        const report = await pc.getStats()
        if (cancelled) return
        const { sample, counters } = sampleCallStats(report.values(), statsCountersRef.current)
        statsCountersRef.current = counters
        setQuality(classifyCallQuality(sample))
      } catch {}
    }
    void poll()
    const t = setInterval(poll, 4000)
    return ()=>{ cancelled = true; clearInterval(t) }
  }, [open, connected])

  // Phase 18 add participant from a 1-1 call. A 1-1 peer connection
  // cannot grow a third leg, so this moves everyone to a group-call
  // room: reuse a group chat that already has all three people, else
  // create one, start the group call there (invite fan-out reaches the
  // peer and the added person), join it, then end this 1-1 call. The
  // peer still chooses to join from the invite — nobody is dragged in
  // silently, and the picker copy says so before confirming.
  const addParticipant = async (person: CallPerson)=>{
    if (peerId == null || inviteBusyId != null) return
    setInviteBusyId(person.id)
    try {
      const required = myId != null ? [myId, peerId, person.id] : [peerId, person.id]
      let convId: number | null = findGroupConversationId(conversations as any, required)
      let title = `${peerName}, ${person.name} and me`
      if (convId == null) {
        title = `${meName}, ${peerName} and ${person.name}`.slice(0, 90)
        const created = await convApi.create({ is_group: true, title, member_ids: [peerId, person.id] })
        if (!created?.success || !created.data?.id) throw new Error('group create failed')
        convId = created.data.id
        title = created.data.title || title
        void useChatStore.getState().fetchConversations()
      } else {
        const existing = (conversations as any[]).find((c:any)=>c.id===convId)
        title = existing?.title || title
      }
      if (convId == null) throw new Error('no group conversation')
      const started = await groupCallsApi.start({ conversation_id: convId, call_type: type })
      if (!started?.success || !started.data?.id) throw new Error('group call start failed')
      useGroupCallStore.getState().join(started.data, title)
      setInviteOpen(false)
      setPendingAdd(null)
      onEnd()
    } catch {
      setNotice(`Could not add ${person.name}. This call is still going — try again.`)
    } finally {
      setInviteBusyId(null)
    }
  }

  // setup media + peer connection - ONLY runs once when open becomes true
  useEffect(()=>{
    // Incoming calls must not ask for mic/camera until Accept is tapped.
    // The caller only sends the offer after acceptance, so media setup
    // can safely wait for that explicit action.
    if (!open || !hasAccepted || setupDoneRef.current) return
    setupDoneRef.current = true
    let cancelled=false

    const setup = async ()=>{
      try {
        // Fetch TURN credentials from server (Cloudflare or static)
        try {
          const turnRes = await callsApi.turn()
          if (turnRes?.success && turnRes.data && Array.isArray(turnRes.data)) {
            iceServersRef.current = turnRes.data
          }
        } catch {}

        const wantVideo = type==='video'
        let stream: MediaStream
        try {
          stream = await requestMediaStream(wantVideo ? 'camera-microphone' : 'microphone', wantVideo)
        } catch (err: any) {
          // Video calls survive a denied/missing/busy camera by asking
          // for microphone only and downgrading to audio. Audio failure
          // is still fatal.
          if (wantVideo) {
            try {
              stream = await requestMediaStream('microphone', false)
            } catch (err2: any) {
              setPermissionError(mediaPermissionError(err2, 'microphone').message)
              return
            }
            setCamOn(false)
            setVideoLive(false)
            setNotice('Camera unavailable — continuing with audio only.')
          } else {
            setPermissionError(mediaPermissionError(err, wantVideo ? 'camera-microphone' : 'microphone').message)
            return
          }
        }
        if (cancelled) { stream.getTracks().forEach(t=>t.stop()); return }
        streamRef.current = stream
        if (localRef.current) localRef.current.srcObject = stream
        setPermissionError(null)

        const pc = new RTCPeerConnection({ iceServers: iceServersRef.current })
        pcRef.current = pc

        stream.getTracks().forEach(track=> pc.addTrack(track, stream))

        pc.ontrack = (e)=>{
          const stream = e.streams[0]
          if (remoteRef.current) {
            remoteRef.current.srcObject = stream
            try { (remoteRef.current.play?.() as any)?.catch?.(()=>{}) } catch {}
          }
          // Voice-only calls have no visible video element: play via audio.
          // (Video calls already hear the peer through the video element;
          // attaching both would double the audio.)
          if (type === 'voice' && remoteAudioRef.current) {
            remoteAudioRef.current.srcObject = stream
            try { (remoteAudioRef.current.play?.() as any)?.catch?.(()=>{}) } catch {}
          }
          setConnected(true)
          setReconnecting(false)
          setStatusText('Connected')
        }

        pc.onicecandidate = (e)=>{
          if (e.candidate && peerId && callId) {
            wsService.send({ type: 'call.ice_candidate', payload: { callId, candidate: JSON.parse(JSON.stringify(e.candidate)), to_user_id: peerId }})
          }
        }

        pc.onconnectionstatechange = ()=>{
          const state = pc.connectionState
          if (state==='connected') { setConnected(true); setReconnecting(false); setStatusText('Connected') }
          if (state==='disconnected') {
            // Transient ICE drops often recover; keep media + timer and
            // say so honestly instead of pretending the call ended.
            setReconnecting(true)
            setStatusText('Connection lost — trying to reconnect…')
          }
          if (state==='failed') {
            setReconnecting(true)
            setConnected(false)
            setStatusText('Connection lost — trying to reconnect…')
          }
          if (state==='closed') onEnd()
        }

        // ICE credential refresh: fetch new TURN credentials every 5 min and apply via setConfiguration
        refreshIntervalRef.current = setInterval(async () => {
          if (pc.connectionState !== 'connected') return
          try {
            const turnRes = await callsApi.turn()
            if (turnRes?.success && turnRes.data && Array.isArray(turnRes.data)) {
              pc.setConfiguration({ iceServers: turnRes.data })
            }
          } catch {}
        }, 300000)

        // Handle pending offer (callee received offer before media was ready)
        if (isCallerRef.current===false && pendingOfferRef.current) {
          const offer = pendingOfferRef.current
          await pc.setRemoteDescription(new RTCSessionDescription(offer))
          await flushIce()
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          if (peerId && callId) {
            wsService.send({ type: 'call.answer', payload: { callId, sdp: JSON.parse(JSON.stringify(answer)), to_user_id: peerId }})
          }
          pendingOfferRef.current = null
          setStatusText('Connected')
        } else if (isCallerRef.current) {
          setStatusText('Ringing...')
        }

      } catch (err:any) {
        setPermissionError(mediaPermissionError(err, type === 'video' ? 'camera-microphone' : 'microphone').message)
      }
    }
    setup()

    // WS listeners
    const onOffer = async (payload:any)=>{
      if (payload.callId && callId && payload.callId !== callId) return
      const sdp = payload.sdp || payload
      if (!pcRef.current) {
        pendingOfferRef.current = sdp
        return
      }
      try {
        await pcRef.current.setRemoteDescription(new RTCSessionDescription(sdp))
        await flushIce()
        const answer = await pcRef.current.createAnswer()
        await pcRef.current.setLocalDescription(answer)
        if (peerId && callId) {
          wsService.send({ type: 'call.answer', payload: { callId, sdp: JSON.parse(JSON.stringify(answer)), to_user_id: peerId }})
        }
        setStatusText('Connected')
      } catch (e){ console.error('offer handle', e) }
    }

    const onAnswer = async (payload:any)=>{
      if (payload.callId && callId && payload.callId !== callId) return
      const sdp = payload.sdp || payload
      try {
        if (pcRef.current && pcRef.current.signalingState !== 'stable') {
          await pcRef.current.setRemoteDescription(new RTCSessionDescription(sdp))
          await flushIce()
          setConnected(true)
          setStatusText('Connected')
        }
      } catch (e){ console.error('answer', e) }
    }

    const onIce = async (payload:any)=>{
      if (payload.callId && callId && payload.callId !== callId) return
      const candidate = payload.candidate
      if (!candidate) return
      try {
        const pc = pcRef.current
        if (!pc || pc.signalingState === 'closed') return
        if (!pc.remoteDescription) {
          // Too early: queue for flushIce() after the remote description lands.
          if (pendingIceRef.current.length < 50) pendingIceRef.current.push(candidate)
          return
        }
        await pc.addIceCandidate(new RTCIceCandidate(candidate))
      } catch {}
    }

    const onAccepted = async ()=>{
      // Caller side: peer accepted, create offer now
      if (isCallerRef.current && pcRef.current && peerId && callId) {
        try {
          const offer = await pcRef.current.createOffer()
          await pcRef.current.setLocalDescription(offer)
            wsService.send({ type: 'call.offer', payload: { callId, sdp: JSON.parse(JSON.stringify(offer)), to_user_id: peerId }})
          setStatusText('Connecting...')
        } catch (e){ console.error('create offer', e)}
      }
    }

    wsService.on('call.offer', onOffer)
    wsService.on('call.answer', onAnswer)
    wsService.on('call.ice_candidate', onIce)
    wsService.on('call.accepted', onAccepted)

    const onCaption = (p:any)=>{
      if (p?.from_user_id == null || p.from_user_id !== peerId) return
      const t = fitCaption(p?.text || '')
      if (!t) return
      setCaption(t)
      if (capExpireRef.current) clearTimeout(capExpireRef.current)
      capExpireRef.current = setTimeout(()=> setCaption(null), 8000)
    }
    wsService.on('group_call.caption', onCaption)

    return ()=>{
      cancelled=true
      setupDoneRef.current = false
      if (refreshIntervalRef.current) { clearInterval(refreshIntervalRef.current); refreshIntervalRef.current = null }
      wsService.off('call.offer', onOffer)
      wsService.off('call.answer', onAnswer)
      wsService.off('call.ice_candidate', onIce)
      wsService.off('call.accepted', onAccepted)
      wsService.off('group_call.caption', onCaption)
      try { screenStreamRef.current?.getTracks().forEach(t=>t.stop()) } catch {}
      screenStreamRef.current=null
      cameraTrackRef.current=null
      setSharing(false)
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') {
          const r = recorderRef.current
          recorderRef.current = null
          r.stop() // onstop finalizes: uploads + posts to chat even as we unmount
        } else {
          stopRecTracks()
        }
      } catch {}
      if (recTimerRef.current) { clearInterval(recTimerRef.current); recTimerRef.current = null }
      setRecording(false)
      try { recCtlRef.current?.stop() } catch {}
      recCtlRef.current = null
      ccRef.current = false
      if (capExpireRef.current) { clearTimeout(capExpireRef.current); capExpireRef.current = null }
      setCcOn(false)
      setCaption(null)
      pcRef.current?.close()
      pcRef.current=null
      streamRef.current?.getTracks().forEach(t=>t.stop())
      streamRef.current=null
      pendingOfferRef.current=null
      pendingIceRef.current=[]
      setConnected(false)
      setElapsed(0)
    }
  }, [open, hasAccepted, setupAttempt, type, callId, peerId]) // NOT isIncoming - uses isCallerRef instead

  const stopShare = async (silent = false) => {
    try { screenStreamRef.current?.getTracks().forEach(t=>t.stop()) } catch {}
    screenStreamRef.current = null
    const pc = pcRef.current
    const cam = cameraTrackRef.current
    try {
      if (pc && cam) {
        const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video')
        if (sender) await sender.replaceTrack(cam)
      }
    } catch {}
    cameraTrackRef.current = null
    if (streamRef.current && localRef.current) {
      try { localRef.current.srcObject = streamRef.current } catch {}
    }
    setSharing(false)
    if (!silent) setNotice(null)
  }

  const startShare = async () => {
    const pc = pcRef.current
    if (!pc || !connected) { setNotice('Connect first, then share your screen.'); return }
    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video')
    if (!sender) { setNotice('Screen share needs a video call with camera track.'); return }
    if (!('getDisplayMedia' in (navigator.mediaDevices || {} as any))) {
      setNotice('Screen share is not supported in this browser.')
      return
    }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      const track = screen.getVideoTracks()[0]
      if (!track) { screen.getTracks().forEach(t=>t.stop()); return }
      if (!cameraTrackRef.current) cameraTrackRef.current = sender.track
      screenStreamRef.current = screen
      await sender.replaceTrack(track)
      if (localRef.current) {
        try { localRef.current.srcObject = screen } catch {}
      }
      setSharing(true)
      setNotice('You are sharing your screen — peers see it live.')
      track.onended = () => { void stopShare() }
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') setNotice('Screen share cancelled.')
      else setNotice(err?.message || 'Could not start screen share.')
    }
  }

  // Phase 17: flip between front and rear cameras. The new track
  // replaces the old one on the existing sender (no renegotiation),
  // camOn is preserved, and a single-camera device gets an honest
  // notice instead of a silent no-op.
  const flipCamera = async () => {
    if (sharing || !camOn || flipping) return
    const stream = streamRef.current
    const oldTrack = stream?.getVideoTracks()[0]
    if (!stream || !oldTrack || !navigator.mediaDevices?.getUserMedia) {
      setNotice('Camera is not ready yet.')
      return
    }
    setFlipping(true)
    const next: 'user' | 'environment' = facingMode === 'user' ? 'environment' : 'user'
    let newTrack: MediaStreamTrack | null = null
    try {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        const cameras = devices.filter((d) => d.kind === 'videoinput')
        if (cameras.length === 1) {
          setNotice('Only one camera was found on this device.')
          return
        }
      } catch { /* enumeration is best-effort; try the flip anyway */ }
      let media: MediaStream
      try {
        media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: next } }, audio: false })
      } catch (err: any) {
        if (err?.name !== 'OverconstrainedError' && err?.name !== 'NotFoundError') throw err
        media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: next }, audio: false })
      }
      newTrack = media.getVideoTracks()[0] || null
      if (!newTrack) throw new Error('No camera track')
      const oldDeviceId = oldTrack.getSettings?.().deviceId
      const newDeviceId = newTrack.getSettings?.().deviceId
      if (oldDeviceId && newDeviceId && oldDeviceId === newDeviceId) {
        newTrack.stop()
        newTrack = null
        setNotice('Only one camera was found on this device.')
        return
      }
      newTrack.enabled = camOn
      const pc = pcRef.current
      const sender = pc?.getSenders().find((x) => x.track && x.track.kind === 'video')
      if (sender) await sender.replaceTrack(newTrack)
      stream.removeTrack(oldTrack)
      stream.addTrack(newTrack)
      oldTrack.stop()
      newTrack = null
      if (localRef.current) {
        try { localRef.current.srcObject = stream } catch {}
      }
      const actual = stream.getVideoTracks()[0]?.getSettings?.().facingMode
      setFacingMode(actual === 'environment' || actual === 'user' ? actual : next)
      setNotice(null)
    } catch (err: any) {
      try { newTrack?.stop() } catch {}
      setNotice(
        err?.name === 'NotAllowedError'
          ? 'Camera access was blocked, so the camera could not be flipped.'
          : 'Could not flip the camera on this device.',
      )
    } finally {
      setFlipping(false)
    }
  }

  // toggle mic/cam
  useEffect(()=>{
    if (streamRef.current) {
      streamRef.current.getAudioTracks().forEach(t=> t.enabled = micOn)
      streamRef.current.getVideoTracks().forEach(t=> t.enabled = camOn)
    }
  }, [micOn, camOn])

  const pickRecMime = (wantVideo: boolean): string => {
    const cands = wantVideo
      ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
      : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
    try {
      for (const m of cands) {
        if (typeof MediaRecorder !== 'undefined' && (MediaRecorder as any).isTypeSupported?.(m)) return m
      }
    } catch {}
    return ''
  }

  const stopRecTracks = () => {
    if (recTimerRef.current) { clearInterval(recTimerRef.current); recTimerRef.current = null }
    cancelAnimationFrame(rafRef.current)
    try { recCtxRef.current?.close() } catch {}
    recCtxRef.current = null
    recStreamRef.current?.getTracks().forEach((t) => {
      // Local/remote call tracks are owned by the call — never stop those.
      if (t.readyState === 'live' && (t as any).__recOwn) {
        try { t.stop() } catch {}
      }
    })
    recStreamRef.current = null
    canvasRef.current = null
  }

  const markOwn = (s: MediaStream) => {
    s.getTracks().forEach((t) => { (t as any).__recOwn = true })
    return s
  }

  const startRecording = async () => {
    if (!connected || recording || recBusy || conversationId == null) return
    const local = streamRef.current
    const remote = remoteRef.current?.srcObject as MediaStream | null
    if (!local) { setNotice('No audio to record yet.'); return }
    if (typeof MediaRecorder === 'undefined') { setNotice('Recording is not supported in this browser.'); return }
    setRecBusy(true)
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext
      if (!Ctx) throw new Error('Audio capture unavailable')
      const ctx = new Ctx()
      try { await ctx.resume() } catch {}
      recCtxRef.current = ctx
      const dest = ctx.createMediaStreamDestination()
      for (const s of [local, remote]) {
        const tracks = (s?.getAudioTracks() ?? []).filter((t) => t.readyState === 'live')
        for (const tr of tracks) {
          try { ctx.createMediaStreamSource(new MediaStream([tr])).connect(dest) } catch {}
        }
      }
      const remoteVideo = remote?.getVideoTracks().find((t) => t.readyState === 'live') ?? null
      const localVideo = local.getVideoTracks().find((t) => t.readyState === 'live' && t.enabled) ?? null
      const wantVideo = type === 'video' && !!remoteVideo
      let recStream: MediaStream
      if (wantVideo && remoteVideo) {
        const canvas = document.createElement('canvas')
        canvas.width = 640
        canvas.height = 480
        canvasRef.current = canvas
        const g = canvas.getContext('2d')!
        const rv = document.createElement('video')
        rv.muted = true
        rv.playsInline = true
        rv.srcObject = new MediaStream([remoteVideo])
        await rv.play().catch(() => {})
        const lv = document.createElement('video')
        let lvReady = false
        if (localVideo) {
          lv.muted = true
          lv.playsInline = true
          lv.srcObject = new MediaStream([localVideo])
          await lv.play().then(() => { lvReady = true }).catch(() => {})
        }
        const draw = () => {
          try {
            g.fillStyle = '#000'
            g.fillRect(0, 0, 640, 480)
            if (rv.videoWidth > 0) g.drawImage(rv, 0, 0, 640, 480)
            if (lvReady && lv.videoWidth > 0) {
              const w = 160
              const h = Math.max(90, Math.round((160 * lv.videoHeight) / Math.max(1, lv.videoWidth)))
              g.drawImage(lv, 640 - w - 12, 480 - h - 12, w, h)
            }
          } catch {}
          rafRef.current = requestAnimationFrame(draw)
        }
        draw()
        const mixed = markOwn(canvas.captureStream(30))
        dest.stream.getAudioTracks().forEach((t) => mixed.addTrack(t))
        recStream = mixed
      } else {
        recStream = dest.stream
      }
      recStreamRef.current = recStream
      const mime = pickRecMime(wantVideo)
      recMimeRef.current = mime
      const rec = mime ? new MediaRecorder(recStream, { mimeType: mime }) : new MediaRecorder(recStream)
      chunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data)
      }
      rec.onstop = () => { void finalizeRecording() }
      recorderRef.current = rec
      rec.start(1000)
      setRecElapsed(0)
      setRecording(true)
      recTimerRef.current = setInterval(() => setRecElapsed((e) => e + 1), 1000)
      // Consent: the peer sees this in chat the moment recording starts.
      try {
        await msgApi.send(conversationId, {
          content: `📹 ${meName} started recording this call`,
          message_type: 'text',
        })
      } catch {}
      setNotice('Recording — the other person was notified in chat.')
    } catch (err: any) {
      setNotice(err?.message || 'Could not start recording.')
      stopRecTracks()
    } finally {
      if (mountedRef.current) setRecBusy(false)
    }
  }

  const finalizeRecording = async () => {
    const chunks = chunksRef.current.splice(0)
    const wasVideo = recMimeRef.current.startsWith('video') || recMimeRef.current === 'video/mp4'
    const ext = recMimeRef.current.includes('mp4') ? 'mp4' : 'webm'
    const mime = recMimeRef.current || (wasVideo ? 'video/webm' : 'audio/webm')
    const secs = recElapsed
    stopRecTracks()
    if (mountedRef.current) {
      setRecording(false)
      setRecBusy(true)
    }
    try {
      if (chunks.length === 0) throw new Error('Empty recording')
      const blob = new Blob(chunks, { type: mime })
      const mm = Math.floor(secs / 60)
      const ss = String(secs % 60).padStart(2, '0')
      const file = new File([blob], `call_recording_${Date.now()}.${ext}`, { type: mime })
      const up: any = await uploadApi.upload(file)
      const att = up?.data
      if (!att?.id) throw new Error('Upload failed')
      if (conversationId != null) {
        await msgApi.send(conversationId, {
          content: `📹 Call recording • ${mm}:${ss}`,
          attachment_ids: [att.id],
          message_type: wasVideo ? 'file' : 'voice',
          ...(wasVideo ? {} : { voice_duration: Math.min(secs, 3600) }),
        })
      }
      if (mountedRef.current) setNotice('Recording saved to chat.')
    } catch {
      // Never lose the take: fall back to a local download.
      try {
        const blob = new Blob(chunks, { type: mime })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `call_recording_${Date.now()}.${ext}`
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 10000)
        if (mountedRef.current) setNotice('Upload failed — recording downloaded instead.')
      } catch {
        if (mountedRef.current) setNotice('Recording failed.')
      }
    } finally {
      if (mountedRef.current) setRecBusy(false)
    }
  }

  const stopRecording = () => {
    const rec = recorderRef.current
    recorderRef.current = null
    if (rec && rec.state !== 'inactive') {
      try { rec.stop() } catch { void finalizeRecording() }
    }
  }

  const toggleCC = () => {
    if (ccRef.current) {
      ccRef.current = false
      try { recCtlRef.current?.stop() } catch {}
      recCtlRef.current = null
      setCcOn(false)
      setCaption(null)
      return
    }
    if (!connected) { setNotice('Connect first, then enable captions.'); return }
    if (!captionsSupported()) { setNotice('Live captions are not supported in this browser.'); return }
    const ctl = createCaptionRecognizer((text, isFinal) => {
      const now = Date.now()
      if (!shouldSendCaption(lastCapSentRef.current, now, isFinal)) return
      lastCapSentRef.current = now
      if (conversationId != null) {
        try {
          wsService.send({ type: 'group_call.caption', payload: { conversation_id: conversationId, text: fitCaption(text) } })
        } catch {}
      }
    }, (message) => {
      ccRef.current = false
      setCcOn(false)
      setNotice(message)
    })
    if (!ctl.start()) {
      setNotice('Could not start speech recognition.')
      return
    }
    recCtlRef.current = ctl
    ccRef.current = true
    setCcOn(true)
    setNotice('Live captions on — both sides see subtitles.')
  }

  if (!open) return null
  const phase: CallPhase = !hasAccepted
    ? 'incoming'
    : reconnecting
      ? 'reconnecting'
      : connected
        ? 'connected'
        : isCallerRef.current
          ? (statusText.startsWith('Connecting') ? 'connecting' : 'calling')
          : 'connecting'
  const phaseText = permissionError
    ? 'Needs camera or microphone access'
    : phase === 'connected'
      ? `${callPhaseLabel(phase, type)} · ${formatElapsed(elapsed)}`
      : callPhaseLabel(phase, type)
  const showRemoteVideo = type === 'video' && (connected || reconnecting)

  const control = (
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    opts: { pressed?: boolean; active?: boolean; danger?: boolean; accept?: boolean; disabled?: boolean; title?: string; badge?: number } = {},
  ) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={opts.pressed}
      title={opts.title || label}
      disabled={opts.disabled}
      onClick={onClick}
      className={`call-control${opts.active ? ' call-control-active' : ''}${opts.danger ? ' call-control-danger' : ''}${opts.accept ? ' call-control-accept' : ''}`}
    >
      <span className="call-control-icon" style={{ position: 'relative' }}>
        {icon}
        {!!opts.badge && (
          <span aria-hidden="true" style={{
            position: 'absolute', top: -6, insetInlineEnd: -10, minWidth: 20, height: 20,
            padding: '0 5px', borderRadius: 999, background: '#e5484d', color: '#fff',
            fontSize: 11, fontWeight: 700, display: 'inline-flex', alignItems: 'center',
            justifyContent: 'center', boxSizing: 'border-box',
          }}>{opts.badge > 9 ? '9+' : opts.badge}</span>
        )}
      </span>
      <span className="call-control-label">{label}</span>
    </button>
  )

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-peer-name"
      aria-describedby="call-phase"
      className="call-screen-v2"
    >
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
      <video ref={remoteRef} autoPlay playsInline className={`call-remote-video ${showRemoteVideo ? 'block' : 'hidden'}`} />
      <div className="call-scrim" aria-hidden="true" />

      <header className="call-topbar">
        <div className="call-topbar-text">
          <h2 id="call-peer-name" className="call-peer-name">{peerName}</h2>
          <p id="call-phase" role="status" aria-live="polite" className="call-phase">
            <span className={`call-phase-dot call-phase-${phase}`} aria-hidden="true" />
            {phaseText}
            {sharing ? ' · Sharing your screen' : ''}
            {!micOn && hasAccepted ? ' · You are muted' : ''}
          </p>
        </div>
        {recording && (
          <p className="call-rec-pill" aria-live="polite">
            <span className="call-rec-dot" aria-hidden="true" /> REC {formatElapsed(recElapsed)}
          </p>
        )}
        {quality && connected && (
          <p className={`call-quality-pill call-quality-${quality}`} role="status">
            <span className="call-quality-dot" aria-hidden="true" /> {callQualityLabel(quality)}
          </p>
        )}
      </header>

      {type === 'video' && videoLive && (
        <figure className="call-pip" aria-label={camOn ? 'Your camera preview' : 'Your camera is off'}>
          <video ref={localRef} autoPlay muted playsInline className={camOn ? `call-pip-video${facingMode === 'environment' && !sharing ? ' call-pip-video-rear17' : ''}` : 'hidden'} />
          {!camOn && <span className="call-pip-off"><VideoOff className="w-6 h-6" aria-hidden="true" /></span>}
          <figcaption>You{!micOn ? ' · muted' : ''}{sharing ? ' · sharing' : facingMode === 'environment' ? ' · rear camera' : ''}</figcaption>
        </figure>
      )}
      {type === 'video' && !videoLive && <video ref={localRef} autoPlay muted playsInline className="hidden" />}

      <main className="call-stage">
        {!showRemoteVideo && (
          <>
            <div className={`call-hero-avatar${phase === 'incoming' || phase === 'calling' ? ' call-hero-ringing' : ''}`} aria-hidden="true">
              {peerAvatar ? <img src={peerAvatar} alt="" /> : <span>{peerName.trim()[0]?.toUpperCase() || '?'}</span>}
            </div>
            <p className="call-stage-name">{peerName}</p>
            <p className="call-stage-phase">{phaseText}</p>
            {phase === 'incoming' && <p className="call-stage-hint">Accept to join — Kronizen will then ask for {type === 'video' ? 'camera and microphone' : 'microphone'} access. Decline to let them know you can’t talk.</p>}
            {phase === 'calling' && <p className="call-stage-hint">Ringing… you can mute or turn your camera off before they answer.</p>}
            {phase === 'reconnecting' && <p className="call-stage-hint">Stay on this screen — Kronizen will keep trying. You can end the call at any time.</p>}
          </>
        )}
        {permissionError && (
          <div role="alert" className="call-alert call-alert-error">
            <strong>{type === 'video' ? 'Camera or microphone unavailable' : 'Microphone unavailable'}</strong>
            <span>{permissionError}</span>
            <button type="button" className="call-alert-retry" onClick={() => { setPermissionError(null); setupDoneRef.current = false; setSetupAttempt((n) => n + 1) }}>
              Try again
            </button>
          </div>
        )}
        {!permissionError && notice && <p role="status" className="call-alert">{notice}</p>}
        {ccOn && caption && (
          <p className="call-caption" aria-live="polite">
            <strong>{peerName}: </strong>{caption}
          </p>
        )}
      </main>

      {chatOpen && hasAccepted && (
        <CallChatPanel messages={chatMsgs} onSend={sendCallChat} onClose={() => setChatOpen(false)} />
      )}
      {inviteOpen && hasAccepted && !pendingAdd && (
        <CallInvitePicker
          title="Add someone"
          hint={`Adding a person moves you and ${peerName} to a group call. They get an invite and choose whether to join.`}
          people={callChatCandidates(conversations as any, myId, [peerId])}
          busyId={inviteBusyId}
          emptyText="No one to add yet — people you already chat with will appear here."
          onPick={(person) => setPendingAdd(person)}
          onClose={() => setInviteOpen(false)}
        />
      )}
      {inviteOpen && pendingAdd && (
        <section
          role="alertdialog"
          aria-label={`Add ${pendingAdd.name} to this call?`}
          style={{
            position: 'absolute', top: 72, bottom: 118, insetInlineEnd: 12, zIndex: 6,
            width: 'min(360px, calc(100vw - 24px))', display: 'flex', flexDirection: 'column',
            gap: 12, padding: 16, boxSizing: 'border-box', overflowY: 'auto',
            background: 'rgba(18,18,24,0.94)', color: '#fff', borderRadius: 20,
            border: '1px solid rgba(255,255,255,0.16)', boxShadow: '0 18px 50px rgba(0,0,0,0.5)',
          }}
        >
          <h3 style={{ margin: 0, fontSize: 16 }}>Add {pendingAdd.name}?</h3>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, opacity: 0.85 }}>
            This 1-to-1 call ends and a group call starts. {peerName} and {pendingAdd.name} get
            an invite to join it — if they don’t join, you’ll be waiting in the group call.
            A group chat with the three of you is used, or created if there isn’t one.
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 'auto' }}>
            <button type="button" disabled={inviteBusyId != null} onClick={() => setPendingAdd(null)}
              style={{ flex: 1, minHeight: 48, borderRadius: 14, border: '1px solid rgba(255,255,255,0.25)', background: 'transparent', color: '#fff', cursor: 'pointer', fontSize: 15 }}>
              Back
            </button>
            <button type="button" disabled={inviteBusyId != null} onClick={() => void addParticipant(pendingAdd)}
              style={{ flex: 1, minHeight: 48, borderRadius: 14, border: 'none', background: 'var(--accent, #6c5ce7)', color: '#fff', cursor: 'pointer', fontSize: 15, fontWeight: 600 }}>
              {inviteBusyId != null ? 'Starting…' : 'Start group call'}
            </button>
          </div>
        </section>
      )}

      <FloatingCallReactions reactions={floatingReactions} />
      {reactionsOpen && hasAccepted && connected && (
        <CallReactionsBar onPick={sendCallReaction} onClose={() => setReactionsOpen(false)} />
      )}

      <footer className="call-dock-wrap">
        <div className="call-dock" role="group" aria-label="Call controls">
          {hasAccepted && control(micOn ? 'Mute' : 'Unmute', micOn ? <Mic className="w-6 h-6" /> : <MicOff className="w-6 h-6" />, () => setMicOn(!micOn), { pressed: !micOn, active: !micOn, title: micOn ? 'Mute microphone' : 'Unmute microphone' })}
          {hasAccepted && type === 'video' && videoLive && control(camOn ? 'Camera off' : 'Camera on', camOn ? <Video className="w-6 h-6" /> : <VideoOff className="w-6 h-6" />, () => setCamOn(!camOn), { pressed: !camOn, active: !camOn, title: camOn ? 'Turn camera off' : 'Turn camera on' })}
          {hasAccepted && type === 'video' && videoLive && camOn && !sharing && control('Flip', <SwitchCamera className="w-6 h-6" />, () => { void flipCamera() }, { disabled: flipping, title: facingMode === 'user' ? 'Switch to rear camera' : 'Switch to front camera' })}
          {hasAccepted && type === 'video' && connected && !permissionError && control(sharing ? 'Stop share' : 'Share', sharing ? <ScreenShareOff className="w-6 h-6" /> : <ScreenShare className="w-6 h-6" />, () => { void (sharing ? stopShare() : startShare()) }, { pressed: sharing, active: sharing, title: sharing ? 'Stop sharing your screen' : 'Share your screen' })}
          {hasAccepted && connected && !permissionError && conversationId != null && control(recording ? 'Stop rec' : 'Record', <span className={`call-record-dot${recording ? ' call-record-live' : ''}`} aria-hidden="true" />, () => { void (recording ? stopRecording() : startRecording()) }, { pressed: recording, active: recording, disabled: recBusy, title: recording ? `Stop recording (${formatElapsed(recElapsed)})` : 'Record this call — the other person is notified in chat' })}
          {hasAccepted && connected && !permissionError && conversationId != null && control('Captions', <Captions className="w-6 h-6" />, toggleCC, { pressed: ccOn, active: ccOn, title: ccOn ? 'Turn off live captions' : 'Turn on live captions' })}
          {hasAccepted && connected && control('React', <Smile className="w-6 h-6" />, () => { setChatOpen(false); setInviteOpen(false); setPendingAdd(null); setReactionsOpen(v=>!v) }, { pressed: reactionsOpen, active: reactionsOpen, title: 'Send a reaction' })}
          {hasAccepted && connected && control('Chat', <MessageSquare className="w-6 h-6" />, () => { setInviteOpen(false); setPendingAdd(null); setReactionsOpen(false); setChatOpen(v=>!v) }, { pressed: chatOpen, active: chatOpen, badge: chatUnread, title: chatUnread ? `Call chat — ${chatUnread} unread` : 'Call chat' })}
          {hasAccepted && connected && peerId != null && control('Add', <UserPlus className="w-6 h-6" />, () => { setChatOpen(false); setPendingAdd(null); setReactionsOpen(false); setInviteOpen(v=>!v) }, { pressed: inviteOpen, active: inviteOpen, title: 'Add someone to this call' })}
          {hasAccepted ? (
            control('End', <PhoneOff className="w-7 h-7" />, onEnd, { danger: true, title: 'End call' })
          ) : (
            <>
              {control('Decline', <PhoneOff className="w-7 h-7" />, () => onReject?.(), { danger: true, title: 'Decline call' })}
              {control('Accept', <Phone className="w-7 h-7" />, () => { setHasAccepted(true); onAccept?.() }, { accept: true, title: 'Accept call' })}
            </>
          )}
        </div>
        <p className="call-privacy-note">Peer-to-peer call · call chat disappears when the call ends · captions and recording only when you turn them on</p>
      </footer>
    </div>
  )
}
