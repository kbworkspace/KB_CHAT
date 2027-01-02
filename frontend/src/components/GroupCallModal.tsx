import { useEffect, useRef, useState } from 'react'
import { PhoneOff, Mic, MicOff, Video, VideoOff, Captions, SwitchCamera, MessageSquare, UserPlus, Smile, Hand, ScreenShare, ScreenShareOff } from 'lucide-react'
import wsService from '../services/websocket'
import { callsApi, groupCallsApi } from '../services/api'
import { captionsSupported, createCaptionRecognizer, fitCaption, shouldSendCaption } from '../utils/captions'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import { useGroupCallStore } from '../store/groupCall'
import { useFocusTrap } from '../hooks/useDismiss'
import {
  appendCallChat, formatElapsed, groupGridClass, makeCallChatMessage,
  sanitizeCallChatText, type CallChatMessage, type CallPerson,
  CALL_REACTIONS, isCallReaction, makeFloatingReaction, toggleRaisedHand,
} from '../utils/calls'
import { CallChatPanel, CallInvitePicker, CallReactionsBar, FloatingCallReactions, useFloatingReactions } from './CallModal'
import { mediaPermissionError, requestMediaStream } from '../utils/permissions'

type PeerConn = {
  pc: RTCPeerConnection
  queue: RTCIceCandidateInit[]
}

function PeerVideo({ stream, muted, mirrored }: { stream: MediaStream; muted?: boolean; mirrored?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (ref.current) {
      ref.current.srcObject = stream
      try {
        ;(ref.current.play?.() as any)?.catch?.(() => {})
      } catch {}
    }
  }, [stream])
  return <video ref={ref} autoPlay playsInline muted={muted} className="w-full h-full object-cover bg-black" style={mirrored ? { transform: 'scaleX(-1)' } : undefined} />
}

/** Mesh group call: one RTCPeerConnection per peer, roster over WS
 * (`group_call.join/leave/mute`), media over the existing 1-1
 * `call.offer/answer/ice_candidate` relay tagged with `groupCallId`.
 * Glare is resolved deterministically: the higher user id backs off. */
export function GroupCallModal() {
  const joined = useGroupCallStore((s) => s.joined)
  const leaveStore = useGroupCallStore((s) => s.leave)
  const { user } = useAuthStore()
  const myId = user?.id ?? null
  const conv = useChatStore((s) =>
    joined ? s.conversations.find((c: any) => c.id === joined.session.conversation_id) : undefined,
  ) as any

  const [micOn, setMicOn] = useState(true)
  const [camOn, setCamOn] = useState(true)
  // Phase 17 flip camera.
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user')
  const [flipping, setFlipping] = useState(false)
  const [hasCamera, setHasCamera] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [notice, setNotice] = useState<string | null>(null)
  const [remotes, setRemotes] = useState<Record<number, MediaStream>>({})
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [mutedMap, setMutedMap] = useState<Record<number, boolean>>({})
  const [ccOn, setCcOn] = useState(false)
  const [caps, setCaps] = useState<Record<number, { text: string; at: number }>>({})
  const ccRef = useRef(false)
  const capCtlRef = useRef<{start:()=>boolean;stop:()=>void}|null>(null)
  const lastCapSentRef = useRef(0)
  const [, setTick] = useState(0)
  const [confirmEndAll, setConfirmEndAll] = useState(false)
  const [endAllBusy, setEndAllBusy] = useState(false)
  const [endAllError, setEndAllError] = useState<string | null>(null)
  const keepCallRef = useRef<HTMLButtonElement | null>(null)
  // Phase 18: ephemeral in-call chat + invite a group member.
  const [chatOpen, setChatOpen] = useState(false)
  const [chatMsgs, setChatMsgs] = useState<CallChatMessage[]>([])
  const [chatUnread, setChatUnread] = useState(0)
  const chatOpenRef = useRef(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  // Phase 24: reactions, raise hand, screen share.
  const [reactionsOpen, setReactionsOpen] = useState(false)
  const { reactions: floatingReactions, push: pushReaction, clear: clearReactions } = useFloatingReactions()
  const [hands, setHands] = useState<Set<number>>(new Set())
  const [sharing, setSharing] = useState(false)
  const screenStreamRef = useRef<MediaStream | null>(null)
  const cameraTrackRef = useRef<MediaStreamTrack | null>(null)
  const [inviteBusyId, setInviteBusyId] = useState<number | null>(null)
  const [invitedIds, setInvitedIds] = useState<Set<number>>(new Set())
  const [joinedMedia, setJoinedMedia] = useState(false)
  const [setupAttempt, setSetupAttempt] = useState(0)
  const [mediaError, setMediaError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, !!joined, 'container')
  useEffect(() => {
    if (confirmEndAll) requestAnimationFrame(() => keepCallRef.current?.focus())
  }, [confirmEndAll])
  useEffect(() => {
    if (!confirmEndAll) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopPropagation()
      setConfirmEndAll(false); setEndAllError(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [confirmEndAll])

  const session = joined?.session ?? null
  const sessionId = session?.id ?? null
  const convId = session?.conversation_id ?? null
  const isVideo = session?.call_type === 'video'

  const streamRef = useRef<MediaStream | null>(null)
  const pcsRef = useRef<Map<number, PeerConn>>(new Map())
  const iceServersRef = useRef<RTCIceServer[]>([{ urls: 'stun:stun.l.google.com:19302' }])
  const setupDoneRef = useRef(false)
  const leftRef = useRef(false)
  const sessionRef = useRef(session)
  sessionRef.current = session
  const myIdRef = useRef(myId)
  myIdRef.current = myId

  const members: any[] = conv?.members || []
  const nameOf = (uid: number) => {
    if (uid === myId) return 'You'
    const m = members.find((m: any) => m.user_id === uid)
    return m?.display_name || m?.username || `User ${uid}`
  }
  const avatarOf = (uid: number) => members.find((m: any) => m.user_id === uid)?.avatar_url || null

  useEffect(() => { chatOpenRef.current = chatOpen; if (chatOpen) setChatUnread(0) }, [chatOpen])
  // Fresh room, fresh ephemeral chat: nothing carries between calls.
  useEffect(() => {
    setChatMsgs([]); setChatUnread(0); setChatOpen(false)
    setInviteOpen(false); setInvitedIds(new Set()); setInviteBusyId(null)
    setReactionsOpen(false); clearReactions(); setHands(new Set()); setSharing(false)
  }, [sessionId])
  useEffect(() => {
    if (sessionId == null || convId == null) return
    const onGroupChat = (payload: any) => {
      if (!payload || payload.session_id !== sessionId || payload.conversation_id !== convId) return
      const from = payload.from_user_id
      if (from == null || from === myIdRef.current) return
      const text = sanitizeCallChatText(payload.text)
      if (!text) return
      const msg = makeCallChatMessage(from, payload.from_name || nameOf(from), text, false)
      setChatMsgs((list) => appendCallChat(list, msg))
      if (!chatOpenRef.current) setChatUnread((n) => n + 1)
    }
    const off = wsService.on('group_call.chat', onGroupChat)
    return () => { off() }
    // nameOf reads current members; the server also sends from_name.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, convId])

  const sendCallChat = (text: string): boolean => {
    if (sessionId == null || convId == null) return false
    if (!wsService.isConnected()) { setNotice('You are offline — call chat needs a connection.'); return false }
    wsService.send({ type: 'group_call.chat', payload: { conversation_id: convId, session_id: sessionId, text } })
    if (myId != null) {
      setChatMsgs((list) => appendCallChat(list, makeCallChatMessage(myId, 'You', text, true)))
    }
    return true
  }

  const sendReaction = (emoji: (typeof CALL_REACTIONS)[number]) => {
    setReactionsOpen(false)
    if (sessionId == null || convId == null) return
    if (!wsService.isConnected()) { setNotice('You are offline — reactions need a connection.'); return }
    wsService.send({ type: 'group_call.reaction', payload: { conversation_id: convId, session_id: sessionId, emoji } })
    pushReaction(makeFloatingReaction(emoji, 'You', true))
  }

  const myHand = myId != null && hands.has(myId)
  const toggleHand = () => {
    if (sessionId == null || convId == null || myId == null) return
    if (!wsService.isConnected()) { setNotice('You are offline — raise hand needs a connection.'); return }
    const raised = !myHand
    wsService.send({ type: 'group_call.hand', payload: { conversation_id: convId, session_id: sessionId, raised } })
    setHands((h) => toggleRaisedHand(h, myId, raised))
    setNotice(raised ? 'Your hand is raised — everyone in the call can see it.' : null)
  }

  // Phase 24 screen share: swap the video track on every peer sender
  // (no renegotiation), restore the camera on stop. Video calls only —
  // a voice call has no video sender to swap, and we say so honestly.
  const stopShare = async () => {
    try { screenStreamRef.current?.getTracks().forEach((t) => t.stop()) } catch {}
    screenStreamRef.current = null
    const cam = cameraTrackRef.current
    if (cam) {
      cam.enabled = camOn
      for (const { pc } of pcsRef.current.values()) {
        const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video')
        if (sender) { try { await sender.replaceTrack(cam) } catch {} }
      }
    }
    cameraTrackRef.current = null
    if (streamRef.current) setLocalStream(new MediaStream(streamRef.current.getTracks()))
    setSharing(false)
    setNotice(null)
  }

  const startShare = async () => {
    if (!isVideo || !hasCamera) { setNotice('Screen share needs a video call with camera.'); return }
    if (!joinedMedia) { setNotice('Join the call first, then share your screen.'); return }
    if (!('getDisplayMedia' in (navigator.mediaDevices || {} as any))) {
      setNotice('Screen share is not supported in this browser.')
      return
    }
    const cam = streamRef.current?.getVideoTracks()[0]
    if (!cam) { setNotice('Screen share needs a video call with camera.'); return }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      const track = screen.getVideoTracks()[0]
      if (!track) { screen.getTracks().forEach((t) => t.stop()); return }
      cameraTrackRef.current = cam
      screenStreamRef.current = screen
      for (const { pc } of pcsRef.current.values()) {
        const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video')
        if (sender) await sender.replaceTrack(track)
      }
      setLocalStream(screen)
      setSharing(true)
      setNotice('You are sharing your screen — everyone in the call sees it live.')
      track.onended = () => { void stopShare() }
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') setNotice('Screen share cancelled.')
      else setNotice(err?.message || 'Could not start screen share.')
    }
  }

  // Phase 18 add participant: re-ring a group member who is not in the
  // room yet. Only conversation members can join a mesh room, so the
  // picker lists members only; the server enforces the same rule.
  const inviteMember = async (person: CallPerson) => {
    if (sessionId == null || inviteBusyId != null) return
    setInviteBusyId(person.id)
    try {
      const r = await groupCallsApi.invite(sessionId, person.id)
      if (!r?.success) throw new Error('invite failed')
      setInvitedIds((prev) => new Set(prev).add(person.id))
      setNotice(r.data?.online
        ? `Invite sent to ${person.name} — they can join from the group chat.`
        : `${person.name} is offline — they’ll see Join when they open the group chat.`)
    } catch (err: any) {
      setNotice(err?.response?.data?.detail || `Could not invite ${person.name}. Try again.`)
    } finally {
      setInviteBusyId(null)
    }
  }

  const closeAll = () => {
    try { capCtlRef.current?.stop() } catch {}
    capCtlRef.current = null
    ccRef.current = false
    setCcOn(false)
    setCaps({})
    pcsRef.current.forEach(({ pc }) => {
      try {
        pc.close()
      } catch {}
    })
    pcsRef.current.clear()
    try { screenStreamRef.current?.getTracks().forEach((t) => t.stop()) } catch {}
    screenStreamRef.current = null
    cameraTrackRef.current = null
    setSharing(false)
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setRemotes({})
    setJoinedMedia(false)
  }

  const doLeave = (send = true) => {
    if (leftRef.current) return
    leftRef.current = true
    if (send && convId != null && sessionId != null) {
      try {
        wsService.send({
          type: 'group_call.leave',
          payload: { conversation_id: convId, session_id: sessionId },
        })
      } catch {}
    }
    closeAll()
    leaveStore()
  }

  const toggleCC = () => {
    if (ccRef.current) {
      ccRef.current = false
      try { capCtlRef.current?.stop() } catch {}
      capCtlRef.current = null
      setCcOn(false)
      setCaps({})
      return
    }
    if (!streamRef.current) {
      setNotice('Join the audio first, then enable captions.')
      return
    }
    if (!captionsSupported()) {
      setNotice('Live captions are not supported in this browser.')
      return
    }
    const ctl = createCaptionRecognizer((text, isFinal) => {
      const now = Date.now()
      if (!shouldSendCaption(lastCapSentRef.current, now, isFinal)) return
      lastCapSentRef.current = now
      if (convId != null && sessionId != null) {
        try {
          wsService.send({
            type: 'group_call.caption',
            payload: { conversation_id: convId, session_id: sessionId, text: fitCaption(text) },
          })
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
    capCtlRef.current = ctl
    ccRef.current = true
    setCcOn(true)
    setNotice('Live captions on — everyone hears the words too.')
  }

  const sendOffer = async (peerId: number) => {
    const pc = pcsRef.current.get(peerId)?.pc
    if (!pc || convId == null || sessionId == null) return
    try {
      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)
      wsService.send({
        type: 'call.offer',
        payload: {
          to_user_id: peerId,
          conversation_id: convId,
          groupCallId: sessionId,
          sdp: JSON.parse(JSON.stringify(offer)),
        },
      })
    } catch (e) {
      console.error('group offer', e)
    }
  }

  const makePc = (peerId: number): RTCPeerConnection => {
    const existing = pcsRef.current.get(peerId)
    if (existing) return existing.pc
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current })
    pcsRef.current.set(peerId, { pc, queue: [] })
    const local = streamRef.current
    if (local) local.getTracks().forEach((t) => pc.addTrack(t, local))
    // Phase 24: someone joining mid-share must see the screen, not camera.
    const screenTrack = screenStreamRef.current?.getVideoTracks()[0]
    if (screenTrack) {
      const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video')
      if (sender) void sender.replaceTrack(screenTrack).catch(() => {})
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        wsService.send({
          type: 'call.ice_candidate',
          payload: {
            to_user_id: peerId,
            conversation_id: convId,
            groupCallId: sessionId,
            candidate: JSON.parse(JSON.stringify(e.candidate)),
          },
        })
      }
    }
    pc.ontrack = (e) => {
      const stream = e.streams[0]
      if (!stream) return
      setRemotes((r) => ({ ...r, [peerId]: stream }))
      setTick((t) => t + 1)
    }
    return pc
  }

  const flushQueue = async (peerId: number) => {
    const entry = pcsRef.current.get(peerId)
    if (!entry?.pc.remoteDescription) return
    const q = entry.queue.splice(0, 50)
    for (const c of q) {
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(c))
      } catch {}
    }
  };

  useEffect(() => {
    if (!joined || !session || myId == null) return
    if (setupDoneRef.current) return
    setupDoneRef.current = true
    let cancelled = false

    const setup = async () => {
      // Still alive? (race: ended between banner tap and mount)
      try {
        const r = await groupCallsApi.active(session.conversation_id)
        if (cancelled) return
        if (!r?.success || !r.data) {
          setNotice('This call already ended.')
          setTimeout(() => leaveStore(), 1500)
          return
        }
      } catch {}
      try {
        const turnRes = await callsApi.turn()
        if (turnRes?.success && turnRes.data && Array.isArray(turnRes.data)) {
          iceServersRef.current = turnRes.data
        }
      } catch {}
      const wantVideo = session.call_type === 'video'
      let stream: MediaStream
      try {
        stream = await requestMediaStream(wantVideo ? 'camera-microphone' : 'microphone', wantVideo)
      } catch {
        try {
          stream = await requestMediaStream('microphone', false)
        } catch (err: any) {
          if (!cancelled) { const message = mediaPermissionError(err, 'microphone').message; setMediaError(message); setNotice(message) }
          return
        }
        if (!cancelled) {
          setHasCamera(false)
          setCamOn(false)
          setNotice('Camera unavailable — audio only for you.')
        }
      }
      if (cancelled) {
        stream!.getTracks().forEach((t) => t.stop())
        return
      }
      if (stream!.getVideoTracks().length > 0) setHasCamera(true)
      else {
        setHasCamera(false)
        setCamOn(false)
      }
      streamRef.current = stream!
      setLocalStream(stream!)
      setJoinedMedia(true)
      // Announce presence: everyone in the room offers to us.
      wsService.send({
        type: 'group_call.join',
        payload: { conversation_id: session.conversation_id, session_id: session.id },
      })
    }
    void setup()

    const sameRoom = (p: any) =>
      p && p.session_id === session.id && p.conversation_id === session.conversation_id

    const onJoin = (p: any) => {
      if (!sameRoom(p)) return
      const from = p.from_user_id
      if (from == null || from === myIdRef.current) return
      // Everyone offers to the joiner.
      makePc(from)
      void sendOffer(from)
    }

    const onOffer = async (p: any) => {
      if (p?.groupCallId !== session.id) return
      const from = p.from_user_id
      if (from == null || from === myIdRef.current) return
      const me = myIdRef.current ?? 0
      let entry = pcsRef.current.get(from)
      const collision = !!entry && entry.pc.signalingState !== 'stable'
      if (collision && me < from) return // mine wins; they back off
      if (collision && me > from) {
        // Polite: roll back my outgoing offer, take theirs.
        try {
          await entry!.pc.setLocalDescription({ type: 'rollback' } as any)
        } catch {}
      }
      if (!entry) makePc(from)
      entry = pcsRef.current.get(from)!
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(p.sdp || p))
        await flushQueue(from)
        const answer = await entry.pc.createAnswer()
        await entry.pc.setLocalDescription(answer)
        wsService.send({
          type: 'call.answer',
          payload: {
            to_user_id: from,
            conversation_id: session.conversation_id,
            groupCallId: session.id,
            sdp: JSON.parse(JSON.stringify(answer)),
          },
        })
      } catch (e) {
        console.error('group answer', e)
      }
    }

    const onAnswer = async (p: any) => {
      if (p?.groupCallId !== session.id) return
      const from = p.from_user_id
      if (from == null) return
      const entry = pcsRef.current.get(from)
      if (!entry || entry.pc.signalingState !== 'have-local-offer') return
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(p.sdp || p))
        await flushQueue(from)
      } catch (e) {
        console.error('group answer-apply', e)
      }
    }

    const onIce = async (p: any) => {
      if (p?.groupCallId !== session.id) return
      const from = p.from_user_id
      if (from == null) return
      const entry = pcsRef.current.get(from)
      if (!entry) return
      const cand = p.candidate
      if (!cand) return
      if (!entry.pc.remoteDescription) {
        if (entry.queue.length < 50) entry.queue.push(cand)
        return
      }
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(cand))
      } catch {}
    }

    const onLeave = (p: any) => {
      if (!sameRoom(p)) return
      const from = p.from_user_id
      if (from == null) return
      const entry = pcsRef.current.get(from)
      if (entry) {
        try {
          entry.pc.close()
        } catch {}
        pcsRef.current.delete(from)
      }
      setRemotes((r) => {
        if (!(from in r)) return r
        const next = { ...r }
        delete next[from]
        return next
      })
      setMutedMap((m) => {
        if (!(from in m)) return m
        const next = { ...m }
        delete next[from]
        return next
      })
      setHands((h) => (h.has(from) ? toggleRaisedHand(h, from, false) : h))
    }

    const onMute = (p: any) => {
      if (!sameRoom(p)) return
      const from = p.from_user_id
      if (from == null) return
      setMutedMap((m) => ({ ...m, [from]: !!p.muted }))
    }

    const onCaption = (p: any) => {
      if (!sameRoom(p)) return
      const from = p.from_user_id
      if (from == null || from === myIdRef.current) return
      const t = fitCaption(p?.text || '')
      if (!t) return
      setCaps((c) => ({ ...c, [from]: { text: t, at: Date.now() } }))
    }

    const onReaction = (p: any) => {
      if (!sameRoom(p)) return
      const from = p.from_user_id
      if (from == null || from === myIdRef.current) return
      if (!isCallReaction(p.emoji)) return
      pushReaction(makeFloatingReaction(p.emoji, p.from_name || nameOf(from), false))
    }

    const onHand = (p: any) => {
      if (!sameRoom(p)) return
      const from = p.from_user_id
      if (from == null || from === myIdRef.current) return
      setHands((h) => toggleRaisedHand(h, from, p.raised === true))
    }

    const onEnd = (p: any) => {
      if (p?.id !== session.id) return
      doLeave(false)
    }

    const off1 = wsService.on('group_call.join', onJoin)
    const off2 = wsService.on('call.offer', onOffer)
    const off3 = wsService.on('call.answer', onAnswer)
    const off4 = wsService.on('call.ice_candidate', onIce)
    const off5 = wsService.on('group_call.leave', onLeave)
    const off6 = wsService.on('group_call.mute', onMute)
    const off7 = wsService.on('group_call.end', onEnd)
    const off8 = wsService.on('group_call.caption', onCaption)
    const off9 = wsService.on('group_call.reaction', onReaction)
    const off10 = wsService.on('group_call.hand', onHand)
    const clock = setInterval(() => setElapsed((e) => e + 1), 1000)

    return () => {
      cancelled = true
      clearInterval(clock)
      off1()
      off2()
      off3()
      off4()
      off5()
      off6()
      off7()
      off8()
      off9()
      off10()
      // StrictMode-safe: only tear down media when actually leaving.
      if (leftRef.current) return
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined?.session.id, setupAttempt])

  // mic/cam toggles apply to live tracks; mic state is shared with the room
  useEffect(() => {
    streamRef.current?.getAudioTracks().forEach((t) => (t.enabled = micOn))
    if (convId != null && sessionId != null && setupDoneRef.current) {
      try {
        wsService.send({
          type: 'group_call.mute',
          payload: { conversation_id: convId, session_id: sessionId, muted: !micOn },
        })
      } catch {}
    }
  }, [micOn, convId, sessionId])

  useEffect(() => {
    streamRef.current?.getVideoTracks().forEach((t) => (t.enabled = camOn))
  }, [camOn])

  // Phase 17: flip between front and rear cameras, replacing the
  // track on every peer sender (no renegotiation). camOn is
  // preserved; a single-camera device gets an honest notice.
  const flipCamera = async () => {
    if (!camOn || flipping || sharing) return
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
        if (devices.filter((d) => d.kind === 'videoinput').length === 1) {
          setNotice('Only one camera was found on this device.')
          return
        }
      } catch { /* best-effort; try the flip anyway */ }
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
      for (const { pc } of pcsRef.current.values()) {
        const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video')
        if (sender) await sender.replaceTrack(newTrack)
      }
      stream.removeTrack(oldTrack)
      stream.addTrack(newTrack)
      oldTrack.stop()
      newTrack = null
      setLocalStream(new MediaStream(stream.getTracks()))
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

  if (!joined || !session) return null
  const fmt = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  const peerIds = Object.keys(remotes).map(Number)
  const total = peerIds.length + 1
  const liveCaps = Object.entries(caps)
    .filter(([, c]) => Date.now() - c.at < 8000)
    .slice(-3)
  const showVideo = (uid: number | 'me') => {
    if (!isVideo) return false
    if (uid === 'me') {
      if (sharing) return true
      const v = streamRef.current?.getVideoTracks() ?? []
      return camOn && v.length > 0 && v[0].enabled !== false && v[0].readyState === 'live'
    }
    const st = remotes[uid]
    const v = st?.getVideoTracks() ?? []
    return v.length > 0 && v[0].readyState === 'live'
  }

  const tile = (uid: number | 'me') => {
    const isMe = uid === 'me'
    const id = isMe ? (myId as number) : (uid as number)
    const video = showVideo(uid)
    const muted = isMe ? !micOn : !!mutedMap[id]
    const name = nameOf(id)
    return (
      <article
        key={String(uid)}
        className={`call-tile${isMe ? ' call-tile-me' : ''}`}
        aria-label={`${name}${isMe ? ' (you)' : ''}${muted ? ', muted' : ''}${video ? ', camera on' : ', camera off'}${hands.has(id) ? ', hand raised' : ''}`}
      >
        {hands.has(id) && (
          <span className="call-tile-hand"><Hand className="w-3.5 h-3.5" aria-hidden="true" /> Hand up</span>
        )}
        {video ? (
          isMe ? (
            localStream ? <PeerVideo stream={localStream} muted mirrored={facingMode === 'user' && !sharing} /> : <span className="call-tile-avatar" aria-hidden="true">{name[0]?.toUpperCase()}</span>
          ) : (
            <PeerVideo stream={remotes[id]} />
          )
        ) : (
          <span className="call-tile-avatar" aria-hidden="true">
            {avatarOf(id) ? <img src={avatarOf(id)!} alt="" /> : name[0]?.toUpperCase()}
          </span>
        )}
        <span className="call-tile-meta">
          <span className="call-tile-name">{name}{isMe ? ' (you)' : ''}</span>
          <span className={`call-tile-state${muted ? ' call-tile-muted' : ''}`}>
            {muted ? <><MicOff className="w-3.5 h-3.5" aria-hidden="true" /> Muted</> : <><Mic className="w-3.5 h-3.5" aria-hidden="true" /> Mic on</>}
          </span>
        </span>
      </article>
    )
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="group-call-title"
      aria-describedby="group-call-phase"
      className="call-screen-v2 call-group-screen"
    >
      <header className="call-topbar">
        <div className="call-topbar-text">
          <h2 id="group-call-title" className="call-peer-name">{joined.title}</h2>
          <p id="group-call-phase" role="status" aria-live="polite" className="call-phase">
            <span className={`call-phase-dot ${joinedMedia ? 'call-phase-connected' : 'call-phase-connecting'}`} aria-hidden="true" />
            Group {isVideo ? 'video' : 'voice'} call · {total} {total === 1 ? 'person' : 'people'} · {formatElapsed(elapsed)}
            {!micOn ? ' · You are muted' : ''}
          </p>
        </div>
      </header>

      {notice && (
        <div role={mediaError ? 'alert' : 'status'} className="call-alert call-group-notice">
          <span>{notice}</span>
          {mediaError && (
            <button type="button" className="call-alert-retry" onClick={() => { setMediaError(null); setNotice(null); setupDoneRef.current = false; setSetupAttempt((n) => n + 1) }}>
              Try again
            </button>
          )}
        </div>
      )}
      {joinedMedia && total === 1 && (
        <p className="call-waiting">You’re in. Waiting for others to join — they can join from the group chat.</p>
      )}
      {!joinedMedia && !notice && <p className="call-waiting" aria-busy="true">Joining call… allow microphone{isVideo ? ' and camera' : ''} access if asked.</p>}

      <main className={groupGridClass(total)} aria-label={`${total} people in this call`}>
        {tile('me')}
        {peerIds.map((id) => tile(id))}
      </main>

      {ccOn && liveCaps.length > 0 && (
        <div className="call-group-captions" aria-live="polite">
          {liveCaps.map(([uid, c]) => (
            <p key={uid} className="call-caption">
              <strong>{nameOf(Number(uid))}: </strong>{c.text}
            </p>
          ))}
        </div>
      )}

      {chatOpen && (
        <CallChatPanel messages={chatMsgs} onSend={sendCallChat} onClose={() => setChatOpen(false)} />
      )}
      {inviteOpen && (
        <CallInvitePicker
          title="Add someone"
          hint="Only members of this group can join this call. They get an invite and choose whether to join."
          people={members
            .filter((m: any) => m.user_id !== myId)
            .map((m: any) => {
              const inCall = m.user_id in remotes
              const invited = invitedIds.has(m.user_id)
              return {
                id: m.user_id,
                name: m.display_name || m.username || `User ${m.user_id}`,
                avatar: m.avatar_url || null,
                note: inCall ? 'In this call' : invited ? 'Invite sent — tap to send again' : 'Not in this call yet',
                disabled: inCall,
              }
            })}
          busyId={inviteBusyId}
          emptyText="No other group members to invite."
          onPick={(person) => void inviteMember(person)}
          onClose={() => setInviteOpen(false)}
        />
      )}

      {hands.size > 0 && (
        <p className="call-hands-banner" role="status">
          ✋ {[...hands].map((id) => (id === myId ? 'You' : nameOf(id))).join(', ')}{' '}
          {hands.size === 1 ? 'has' : 'have'} a hand raised
        </p>
      )}
      <FloatingCallReactions reactions={floatingReactions} />
      {reactionsOpen && joinedMedia && (
        <CallReactionsBar onPick={sendReaction} onClose={() => setReactionsOpen(false)} />
      )}

      <footer className="call-dock-wrap">
        {confirmEndAll ? (
          <div className="call-confirm" role="alertdialog" aria-labelledby="end-all-title" aria-describedby="end-all-text">
            <div>
              <p id="end-all-title" className="call-confirm-title">End call for everyone?</p>
              <p id="end-all-text" className="call-confirm-text">This disconnects all {total} people. Leaving only removes you.</p>
            </div>
            {endAllError && <p role="alert" className="call-confirm-text">{endAllError}</p>}
            <div className="call-confirm-actions">
              <button ref={keepCallRef} type="button" className="call-confirm-cancel" disabled={endAllBusy} onClick={() => { setConfirmEndAll(false); setEndAllError(null) }}>Keep call</button>
              <button
                type="button"
                className="call-confirm-danger"
                disabled={endAllBusy}
                onClick={async () => {
                  if (endAllBusy) return
                  setEndAllBusy(true)
                  setEndAllError(null)
                  try {
                    const r: any = await groupCallsApi.end(session.id)
                    if (!r?.success) throw new Error(r?.message || 'end failed')
                    doLeave(false)
                  } catch {
                    // Honest failure: the call was NOT ended for everyone,
                    // so stay in it instead of silently just leaving.
                    setEndAllError('Could not end the call for everyone — it is still running. Try again, or Leave to remove only yourself.')
                    setEndAllBusy(false)
                  }
                }}
              >
                {endAllBusy ? 'Ending…' : 'End for everyone'}
              </button>
            </div>
          </div>
        ) : (
          <div className="call-dock" role="group" aria-label="Group call controls">
            <button type="button" onClick={() => setMicOn((v) => !v)} aria-pressed={!micOn} aria-label={micOn ? 'Mute microphone' : 'Unmute microphone'} title={micOn ? 'Mute microphone' : 'Unmute microphone'} className={`call-control${!micOn ? ' call-control-active' : ''}`}>
              <span className="call-control-icon">{micOn ? <Mic className="w-6 h-6" /> : <MicOff className="w-6 h-6" />}</span>
              <span className="call-control-label">{micOn ? 'Mute' : 'Unmute'}</span>
            </button>
            {isVideo && hasCamera && (
              <button type="button" onClick={() => setCamOn((v) => !v)} aria-pressed={!camOn} aria-label={camOn ? 'Turn camera off' : 'Turn camera on'} title={camOn ? 'Turn camera off' : 'Turn camera on'} className={`call-control${!camOn ? ' call-control-active' : ''}`}>
                <span className="call-control-icon">{camOn ? <Video className="w-6 h-6" /> : <VideoOff className="w-6 h-6" />}</span>
                <span className="call-control-label">{camOn ? 'Camera off' : 'Camera on'}</span>
              </button>
            )}
            {isVideo && hasCamera && camOn && !sharing && (
              <button type="button" onClick={() => void flipCamera()} disabled={flipping} aria-label={facingMode === 'user' ? 'Switch to rear camera' : 'Switch to front camera'} title={facingMode === 'user' ? 'Switch to rear camera' : 'Switch to front camera'} className="call-control">
                <span className="call-control-icon"><SwitchCamera className="w-6 h-6" /></span>
                <span className="call-control-label">Flip</span>
              </button>
            )}
            <button type="button" onClick={toggleCC} aria-pressed={ccOn} aria-label={ccOn ? 'Turn off live captions' : 'Turn on live captions'} title={ccOn ? 'Turn off live captions' : 'Live captions'} className={`call-control${ccOn ? ' call-control-active' : ''}`}>
              <span className="call-control-icon"><Captions className="w-6 h-6" /></span>
              <span className="call-control-label">Captions</span>
            </button>
            <button type="button" onClick={() => { setInviteOpen(false); setReactionsOpen(false); setChatOpen((v) => !v) }} aria-pressed={chatOpen} aria-label={chatUnread ? `Call chat — ${chatUnread} unread` : 'Call chat'} title="Call chat" className={`call-control${chatOpen ? ' call-control-active' : ''}`}>
              <span className="call-control-icon" style={{ position: 'relative' }}>
                <MessageSquare className="w-6 h-6" />
                {chatUnread > 0 && (
                  <span aria-hidden="true" style={{
                    position: 'absolute', top: -6, insetInlineEnd: -10, minWidth: 20, height: 20,
                    padding: '0 5px', borderRadius: 999, background: '#e5484d', color: '#fff',
                    fontSize: 11, fontWeight: 700, display: 'inline-flex', alignItems: 'center',
                    justifyContent: 'center', boxSizing: 'border-box',
                  }}>{chatUnread > 9 ? '9+' : chatUnread}</span>
                )}
              </span>
              <span className="call-control-label">Chat</span>
            </button>
            <button type="button" onClick={() => { setChatOpen(false); setReactionsOpen(false); setInviteOpen((v) => !v) }} aria-pressed={inviteOpen} aria-label="Add someone to this call" title="Invite a group member" className={`call-control${inviteOpen ? ' call-control-active' : ''}`}>
              <span className="call-control-icon"><UserPlus className="w-6 h-6" /></span>
              <span className="call-control-label">Add</span>
            </button>
            {isVideo && hasCamera && (
              <button type="button" onClick={() => void (sharing ? stopShare() : startShare())} aria-pressed={sharing} aria-label={sharing ? 'Stop sharing your screen' : 'Share your screen'} title={sharing ? 'Stop sharing your screen' : 'Share your screen'} className={`call-control${sharing ? ' call-control-active' : ''}`}>
                <span className="call-control-icon">{sharing ? <ScreenShareOff className="w-6 h-6" /> : <ScreenShare className="w-6 h-6" />}</span>
                <span className="call-control-label">{sharing ? 'Stop share' : 'Share'}</span>
              </button>
            )}
            <button type="button" onClick={() => { setChatOpen(false); setInviteOpen(false); setReactionsOpen((v) => !v) }} aria-pressed={reactionsOpen} aria-label="Send a reaction" title="Send a reaction" className={`call-control${reactionsOpen ? ' call-control-active' : ''}`}>
              <span className="call-control-icon"><Smile className="w-6 h-6" /></span>
              <span className="call-control-label">React</span>
            </button>
            <button type="button" onClick={toggleHand} aria-pressed={myHand} aria-label={myHand ? 'Lower your hand' : 'Raise your hand'} title={myHand ? 'Lower your hand' : 'Raise your hand'} className={`call-control${myHand ? ' call-control-active' : ''}`}>
              <span className="call-control-icon"><Hand className="w-6 h-6" /></span>
              <span className="call-control-label">{myHand ? 'Hand down' : 'Raise hand'}</span>
            </button>
            <button type="button" onClick={() => setConfirmEndAll(true)} aria-label="End call for everyone" title="End the call for everyone" className="call-control">
              <span className="call-control-icon"><PhoneOff className="w-6 h-6" /></span>
              <span className="call-control-label">End all</span>
            </button>
            <button type="button" onClick={() => doLeave(true)} aria-label="Leave call" title="Leave — the call continues for others" className="call-control call-control-danger">
              <span className="call-control-icon"><PhoneOff className="w-7 h-7" /></span>
              <span className="call-control-label">Leave</span>
            </button>
          </div>
        )}
        <p className="call-privacy-note">Leave removes only you · End all disconnects everyone · call chat disappears when the call ends</p>
      </footer>
    </div>
  )
}
