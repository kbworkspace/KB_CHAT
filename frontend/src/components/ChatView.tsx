import { useRef, useEffect, useState, useMemo, lazy, Suspense } from 'react'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import { useGroupCallStore } from '../store/groupCall'
import { useSettingsStore, getAccentVars, getConvAccent, setConvAccent, resolveTheme } from '../store/settings'
import { useLockStore } from '../store/lock'
import { ACCENTS } from './settings/shared'
import { useToastStore } from '../store/toast'
import { hapticTick, pinchFontStep } from '../utils/motion'
import { MessageBubble } from './MessageBubble'
import { MessageComposer } from './MessageComposer'
import { ChatHeader } from './ChatHeader'
import { BrandLogo } from './BrandLogo'
import { DragDropZone } from './DragDropZone'
import { PollCard } from './PollPanel'
import { EventCard } from './EventPanel'
import { pollApi, eventApi, extrasApi, convApi } from '../services/api'
import wsService from '../services/websocket'
import { formatTime } from '../utils/format'
import { WALLPAPERS, getConvWallpaper, setConvWallpaper, getConvCustomUrl, setConvCustomUrl, convWallpaperView, imageFileToWallpaper, isSlideshowOn, nextSlideshowId } from '../utils/wallpapers'
import { fireEffect, effectForText, parseFxMarker, prettyPreview, isGameMoveMsg } from '../utils/messageEffects'
import { replyTargetForMessage } from '../utils/messageReply'
import { computeWeather } from '../utils/chatWeather'
import { petMood } from '../utils/pet'
import { collapseDeletedRuns } from '../utils/deletedRuns'
import { computeUnreadDivider, unreadDividerLabel } from '../utils/unreadDivider'
import { HighlightedText } from '../utils/searchHighlight'
import { PassportModal } from './PassportModal'
import { OnboardingChecklist } from './OnboardingPanel'
import { sqName } from './ChessGame'
import { parseSlashCommand } from '../utils/slashCommands'
import { EffectOverlay } from './EffectOverlay'
import { DeleteDialog } from './DeleteDialog'
import { ConfirmDialog } from './ConfirmDialog'
import { AiArtDialog } from './AiArtDialog'
import { IcebreakerSheet } from './IcebreakerSheet'
import { LuckyDraw } from './LuckyDraw'
import { getAutoReply, setAutoReply, DEFAULT_REPLY_TEXT } from '../utils/autoReply'
import { ReportDialog } from './ReportDialog'
import { hiddenIds, hideMessage } from '../utils/hidden'
import type { RpsChoice } from './RockPaperScissors'

const TIMER_OPTIONS: { id: string; label: string; seconds: number | null }[] = [
  { id: 'off', label: 'Off', seconds: null },
  { id: '24h', label: '24 hours', seconds: 86400 },
  { id: '7d', label: '7 days', seconds: 604800 },
  { id: '90d', label: '90 days', seconds: 7776000 },
]

function timerLabel(seconds: number | null | undefined): string {
  return TIMER_OPTIONS.find((o) => o.seconds === seconds)?.label || 'Off'
}
import { addXp, countSent } from '../utils/levels'
import { Message } from '../types'

import { X, Bot, Sparkles, FileText, Reply, Edit3, Languages, Bookmark, MessageSquare, Users, Phone, Shield, Globe, ChevronRight, Settings as SettingsIcon, Megaphone } from 'lucide-react'
import { Bell, Search as SearchIcon, Moon, Sun } from 'lucide-react'

// Stable empty-array identity for selectors: returning a fresh [] literal
// would re-render on every store change.
const EMPTY_MSGS: any[] = []

// Markdown renderer lives in its own chunk; plain text shows first.
const AiMarkdown = lazy(() => import('./AiMarkdown'))

export function ChatView({
  onBack, onMobileViewChange, onCall, onProfile, onGroupInfo,
  replyTo, setReplyTo, editTarget, setEditTarget, editText, setEditText,
  lightbox, setLightbox, forwardMsg, setForwardMsg,
  selectedIds, setSelectedIds, savedIds, setSavedIds,
  onMobileMore, onReact, onSave, onAIAction, onPin,
  pinnedMessages, setPinnedMessages,
  aiPanelOpen, setAiPanelOpen, aiLoading, aiError, aiResult, setAiResult, handleAiPanelAction,
  isMuted, onMute, showPolls, setShowPolls, showPinned, setShowPinned, showEvents, setShowEvents,
  showSchedule, setShowSchedule, showInsights, setShowInsights,
  activeRightTab, handleMessageSearch, onNewChat,
  totalUnread, onNotifications, onSearch, onSaved, onSettings, onThemeToggle, onLogout,
  showMessageSearch, messageSearch, setMessageSearch, onCloseSearch,
  onAgent,
  onTheme,
  onOpenStatus,
  // Language selector (from ChatPage)
  showLanguageSelector, languages, languagesLoading, handleLanguageSelect, handleTranslateClick, onCloseLanguageSelector
}: any) {
  const { user } = useAuthStore()
  const settings = useSettingsStore()
  const toast = useToastStore(s => s.push)
  // Selective subscriptions: the whole store changes on every typing tick
  // and every message in any chat — subscribing wholesale re-renders this
  // entire view for all of that. Only the open conversation's slices here.
  const currentConversationId = useChatStore((s: any) => s.currentConversationId)
  const currentMsgs = useChatStore((s: any) =>
    (currentConversationId ? s.messages[currentConversationId] : undefined) ?? EMPTY_MSGS,
  )
  const hasMoreForConv = useChatStore((s: any) =>
    currentConversationId ? s.hasMore[currentConversationId] : undefined,
  )
  const isCurrentLoading = useChatStore((s: any) =>
    (currentConversationId ? s.loadingMessages[currentConversationId] : undefined) ?? false,
  )
  const sendMessage = useChatStore((s: any) => s.sendMessage)
  const editMessage = useChatStore((s: any) => s.editMessage)
  const deleteMessage = useChatStore((s: any) => s.deleteMessage)
  const fetchMessages = useChatStore((s: any) => s.fetchMessages)
  const fetchConversations = useChatStore((s: any) => s.fetchConversations)
  const retryMessage = useChatStore((s: any) => s.retryMessage)
  const currentConv = useChatStore(s => s.conversations.find((c: any) => c.id === currentConversationId))
  const unreadSnapshot = useChatStore((s: any) => s.unreadSnapshot)
  const typingSet = useChatStore((s: any) => currentConversationId ? s.typingUsers[currentConversationId] : undefined)
  const myRole = (currentConv as any)?.members?.find((m: any) => m.user_id === user?.id)?.role
  const announceLocked = !!(currentConv as any)?.is_group && !!(currentConv as any)?.only_admins_can_send && myRole !== 'owner' && myRole !== 'admin'
  const slowModeSeconds = (currentConv as any)?.slow_mode_seconds ?? null
  const slowExempt = myRole === 'owner' || myRole === 'admin'
  const [slowServerWait, setSlowServerWait] = useState(0)
  const [nowTick, setNowTick] = useState(Date.now())
  const [passportMid, setPassportMid] = useState<number | null>(null)
  const weather = useMemo(() => computeWeather(currentMsgs, nowTick), [currentMsgs, nowTick])
  const petMoodNow = useMemo(() => {
    const dayAgo = nowTick - 24 * 3600 * 1000
    const n = (currentMsgs as any[]).filter((m: any) => m?.created_at && new Date(m.created_at).getTime() >= dayAgo).length
    return petMood(n)
  }, [currentMsgs, nowTick])
  useEffect(() => {
    if (!slowModeSeconds || slowExempt) return
    const t = setInterval(() => setNowTick(Date.now()), 1000)
    return () => clearInterval(t)
  }, [slowModeSeconds, slowExempt, currentConversationId])
  useEffect(() => {
    if (slowServerWait > 0) {
      const t = setTimeout(() => setSlowServerWait(v => Math.max(0, v - 1)), 1000)
      return () => clearTimeout(t)
    }
  }, [slowServerWait])
  const slowRemaining = (() => {
    if (!slowModeSeconds || slowExempt || !(currentConv as any)?.is_group) return 0
    let clientRemain = 0
    try {
      const own = [...(currentMsgs as any[])].reverse().find((m: any) => m.sender_id === user?.id && m.id > 0 && m.created_at)
      if (own) {
        const elapsed = (nowTick - new Date(own.created_at).getTime()) / 1000
        clientRemain = Math.ceil(slowModeSeconds - elapsed)
      }
    } catch {}
    return Math.max(clientRemain > 0 ? clientRemain : 0, slowServerWait)
  })()
  // Auto-translate: per-conversation target language (local map).
  const [autoTrMap, setAutoTrMap] = useState<Record<number, string>>(() => {
    try {
      const raw = localStorage.getItem('kb_autotranslate')
      const m = raw ? JSON.parse(raw) : {}
      return m && typeof m === 'object' ? m : {}
    } catch {
      return {}
    }
  })
  const autoTrLang = currentConversationId != null ? (autoTrMap[currentConversationId] ?? null) : null
  const toggleAutoTr = () => {
    if (currentConversationId == null) return
    const next = { ...autoTrMap }
    if (next[currentConversationId]) {
      delete next[currentConversationId]
      toast('Auto-translate off', 'info')
    } else {
      const code = (settings as any)?.app_language || 'en'
      const hit = (languages || []).find((l: any) => l.code === code)
      const fallback: Record<string, string> = { en: 'English', ta: 'Tamil', hi: 'Hindi', es: 'Spanish', fr: 'French', de: 'German', ar: 'Arabic', zh: 'Chinese (Simplified)', ja: 'Japanese', ko: 'Korean', pt: 'Portuguese', ru: 'Russian' }
      const lang = hit?.name || fallback[code] || 'English'
      next[currentConversationId] = lang
      toast(`Auto-translating incoming messages to ${lang}`, 'success')
    }
    try {
      localStorage.setItem('kb_autotranslate', JSON.stringify(next))
    } catch {}
    setAutoTrMap(next)
  }
  // Group call room banner (store-driven; invite/end arrive over WS).
  const groupRoom = useGroupCallStore((s) =>
    currentConversationId != null ? (s.activeByConv[currentConversationId] ?? null) : null,
  )
  const groupJoinedId = useGroupCallStore((s) => s.joined?.session.id ?? null)
  useEffect(() => {
    if ((currentConv as any)?.is_group && currentConversationId) {
      useGroupCallStore.getState().fetchActive(currentConversationId).catch(() => {})
    }
  }, [currentConversationId, (currentConv as any)?.is_group])

  const [isAtBottom, setIsAtBottom] = useState(true)
  const [showWallpaper, setShowWallpaper] = useState(false)
  // Phase 28: Contact/Group info "Chat wallpaper" row opens this picker.
  useEffect(() => {
    const open = () => setShowWallpaper(true)
    window.addEventListener('kb:open-wallpaper', open)
    return () => window.removeEventListener('kb:open-wallpaper', open)
  }, [])
  const [showTimer, setShowTimer] = useState(false)
  const [convWp, setConvWp] = useState<string | null>(null)
  const [showArt, setShowArt] = useState(false)
  const [convWpMsg, setConvWpMsg] = useState<string | null>(null)
  const [convAccent, setConvAccentState] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null)
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'poll-close'; pollId: number }
    | { kind: 'poll-delete'; pollId: number }
    | { kind: 'selected-delete'; count: number }
    | null
  >(null)
  const [showIce, setShowIce] = useState(false)
  const [showDraw, setShowDraw] = useState(false)
  const [showAutoReply, setShowAutoReply] = useState(false)
  const [autoReplyOn, setAutoReplyOn] = useState(false)
  const [autoReplyText, setAutoReplyText] = useState(DEFAULT_REPLY_TEXT)
  const [reportTarget, setReportTarget] = useState<any | null>(null)
  const pendingJump = useChatStore((s: any) => s.pendingJump)
  // Jump landing (PE-2A search/saved jumps, PE-2J in-conversation jumps):
  // scroll to the exact message + flash it.
  useEffect(() => {
    if (!pendingJump || pendingJump.cid !== currentConversationId) return
    if (!pendingJump.found) {
      useChatStore.getState().clearPendingJump()
      return
    }
    const mid = pendingJump.mid
    useChatStore.getState().clearPendingJump()
    requestAnimationFrame(() => {
      setTimeout(() => {
        document.getElementById(`msg-${mid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        setFlashId(mid)
        setTimeout(() => setFlashId(null), 1800)
      }, 80)
    })
  }, [pendingJump, currentConversationId])
  const hiddenTick = useChatStore((s: any) => s.hiddenTick)
  const convWpFileRef = useRef<HTMLInputElement>(null)
  const [showNewIndicator, setShowNewIndicator] = useState(false)
  const [showRefresh, setShowRefresh] = useState(false)
  // In-conversation message search.
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [flashId, setFlashId] = useState<number | null>(null)

  const runMessageSearch = async () => {
    const q = (messageSearch || '').trim()
    if (!q || !currentConversationId) return
    setSearchLoading(true)
    setSearched(false)
    try {
      const res = await useChatStore.getState().searchMessages(q, currentConversationId)
      setSearchResults(Array.isArray(res) ? res : [])
    } catch { setSearchResults([]) }
    setSearchLoading(false)
    setSearched(true)
  }

  const jumpToMessage = async (m: any) => {
    // Route through the guarded store jump (PE-2J): it fetches the page
    // ending at the target, so old messages outside the loaded window land
    // exactly instead of silently missing their scroll target. The plain
    // latest-page fetch below could never reach them.
    await useChatStore.getState().jumpToMessageId(m.conversation_id, m.id)
    onMobileViewChange('chat')
  }

  useEffect(() => {
    setSearchResults([])
    setSearched(false)
  }, [currentConversationId])
  // Polls & events rendered inline in the message flow (not just the panels)
  const [convPolls, setConvPolls] = useState<any[]>([])
  const [convEvents, setConvEvents] = useState<any[]>([])

  useEffect(() => {
    setConvPolls([])
    setConvEvents([])
    if (!currentConversationId) return
    const cid = currentConversationId
    // One round trip for polls + events + pins (was three serial calls).
    extrasApi.get(cid).then((r: any) => {
      if (r?.success && currentConversationId === cid) {
        // Backend once shipped an envelope object here instead of a list;
        // never let a non-array into state (it crashes the flow's .map).
        const polls = r.data?.polls
        setConvPolls(Array.isArray(polls) ? polls : [])
        const evs = r.data?.events
        setConvEvents(Array.isArray(evs) ? evs : (evs?.events || []))
        setPinnedMessages(r.data?.pinned || [])
      }
    }).catch(() => {})
  }, [currentConversationId])

  // Live poll/event updates over the socket, scoped to the open conversation
  useEffect(() => {
    const sameConv = (p: any) => !!p && p.conversation_id === useChatStore.getState().currentConversationId
    const onPollUpsert = (p: any) => {
      if (!sameConv(p)) return
      setConvPolls(ps => {
        const i = ps.findIndex(x => x.id === p.id)
        if (i < 0) return [...ps, p]
        const n = [...ps]; n[i] = p; return n
      })
    }
    const onPollDel = (p: any) => {
      if (!sameConv(p)) return
      setConvPolls(ps => ps.filter(x => x.id !== p.id))
    }
    const onEventUpsert = (p: any) => {
      if (!sameConv(p)) return
      setConvEvents(es => {
        const i = es.findIndex(x => x.id === p.id)
        if (i < 0) return [...es, p]
        const n = [...es]; n[i] = p; return n
      })
    }
    const onEventDel = (p: any) => {
      if (!sameConv(p)) return
      setConvEvents(es => es.filter(x => x.id !== p.id))
    }
    const offs = [
      wsService.on('poll.created', onPollUpsert),
      wsService.on('poll.updated', onPollUpsert),
      wsService.on('poll.deleted', onPollDel),
      wsService.on('event.created', onEventUpsert),
      wsService.on('event.updated', onEventUpsert),
      wsService.on('event.deleted', onEventDel),
    ]
    return () => { offs.forEach(off => off && off()) }
  }, [])

  const listRef = useRef<HTMLDivElement>(null)
  const aiResultRef = useRef<HTMLDivElement>(null)
  const isLoadingMoreRef = useRef(false)
  const scrollSnapshotRef = useRef<{ prevHeight: number; prevTop: number; convId: number } | null>(null)
  const prevMsgLenRef = useRef(0)
  const lastFxIdRef = useRef<number | null>(null)

  const typingNames = typingSet && settings.typing_indicators ? Array.from(typingSet).map((uid: any) => {
    const mem = currentConv?.members?.find((m: any) => m.user_id === uid)
    return mem?.display_name || 'Someone'
  }).join(', ') : ''

  const scrollToBottom = (smooth = true) => {
    const el = listRef.current; if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    setShowNewIndicator(false); setIsAtBottom(true)
  }

  const [scrollProgress, setScrollProgress] = useState(0)
  const pinchRef = useRef<{ dist: number; done: boolean } | null>(null)
  const handleMessageScroll = () => {
    const el = listRef.current; if (!el) return
    const max = el.scrollHeight - el.clientHeight
    setScrollProgress(max > 0 ? Math.min(1, el.scrollTop / max) : 1)
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100
    setIsAtBottom(atBottom)
    if (atBottom) setShowNewIndicator(false)
    if (el.scrollTop < 80 && hasMoreForConv && !isLoadingMoreRef.current && !isCurrentLoading) {
      const firstId = currentMsgs[0]?.id; if (!firstId) return
      isLoadingMoreRef.current = true
      scrollSnapshotRef.current = { prevHeight: el.scrollHeight, prevTop: el.scrollTop, convId: currentConversationId! }
      fetchMessages(currentConversationId!, firstId)
    }
  }

  const prevLoadingRef = useRef(isCurrentLoading)
  useEffect(() => {
    if (prevLoadingRef.current && !isCurrentLoading && scrollSnapshotRef.current) {
      const { prevHeight, prevTop, convId } = scrollSnapshotRef.current
      if (convId === currentConversationId) {
        scrollSnapshotRef.current = null
        requestAnimationFrame(() => {
          if (listRef.current) { const newHeight = listRef.current.scrollHeight; listRef.current.scrollTop = prevTop + (newHeight - prevHeight) }
        })
      } else { scrollSnapshotRef.current = null }
      isLoadingMoreRef.current = false
    }
    prevLoadingRef.current = isCurrentLoading
  }, [isCurrentLoading, currentConversationId])

  useEffect(() => {
    const len = currentMsgs.length
    if (len > prevMsgLenRef.current) {
      // Instant (non-animated) follow while pinned to the bottom: smooth
      // scrolling on every arrival visibly shoves the composer around,
      // especially as the list grows. The ↓ pill keeps smooth scrolling
      // for user-initiated jumps.
      if (isAtBottom) setTimeout(() => scrollToBottom(false), 30)
      else setShowNewIndicator(true)
    }
    prevMsgLenRef.current = len
    // Celebration effects: a brand-new incoming message (not history load,
    // not our own echo) whose text matches a trigger phrase plays fullscreen.
    const last = currentMsgs[currentMsgs.length - 1]
    if (last && last.id !== lastFxIdRef.current) {
      const firstSight = lastFxIdRef.current !== null
      lastFxIdRef.current = last.id
      const created = last.created_at ? new Date(last.created_at).getTime() : 0
      const fresh = last.id > 0 && (!created || Date.now() - created < 120000)
      if (firstSight && fresh && last.sender_id !== user?.id) {
        const raw = last.is_encrypted ? '' : (last.content || '')
        // Sender-chosen effect (marker tag) wins; otherwise keyword fallback.
        const kind = parseFxMarker(raw) ?? effectForText(raw)
        if (kind) setTimeout(() => fireEffect(kind), 450)
        awardActivity(false)
      }
    }
  }, [currentMsgs.length])

  useEffect(() => {
    setIsAtBottom(true); setShowNewIndicator(false); setTimeout(() => scrollToBottom(false), 100)
    lastFxIdRef.current = null
    setConvWp(getConvWallpaper(currentConversationId))
    setConvAccentState(getConvAccent(currentConversationId))
    const ar = getAutoReply(currentConversationId)
    setAutoReplyOn(ar.on)
    setAutoReplyText(ar.text)
    setShowAutoReply(false)
  }, [currentConversationId])

  // Wallpaper slideshow: rotate the global wallpaper every 45s (local only,
  // per-chat overrides keep winning while set).
  useEffect(() => {
    const t = setInterval(() => {
      try {
        if (!isSlideshowOn()) return
        const st = useSettingsStore.getState()
        st.setLocal({ chat_wallpaper: nextSlideshowId(st.chat_wallpaper) })
      } catch {}
    }, 45000)
    return () => clearInterval(t)
  }, [])

  const exportChat = () => {
    if (!currentMsgs.length) return
    const lines = currentMsgs
      .filter((m: any) => !m.is_deleted && !isGameMoveMsg(m.content))
      .map((m: any) => {
        const who = m.sender_id === user?.id ? 'You' : (m.sender_display_name || m.sender_username || 'Unknown')
        const when = m.created_at ? new Date(m.created_at).toLocaleString() : ''
        const body = m.is_encrypted
          ? '🔒 Encrypted message'
          : (prettyPreview(m.content) || (m.attachments?.length ? `[${m.attachments.length} attachment(s)]` : ''))
        return `[${when}] ${who}: ${body}`
      })
    const title = (currentConv as any)?.title || (currentConv as any)?.name || 'chat'
    const blob = new Blob(
      [`Kronizen export — ${title}\nExported ${new Date().toLocaleString()}\n\n${lines.join('\n')}`],
      { type: 'text/plain;charset=utf-8' }
    )
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `kronizen-${String(title).replace(/[^\w-]+/g, '_')}.txt`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  }

  const handlePollVote = async (pollId: number, opts: number[]) => {
    try {
      const res = await pollApi.vote(pollId, opts)
      if (res?.success && res.data) {
        setConvPolls(ps => ps.map(p => p.id === pollId ? res.data : p))
        const { quizHit } = await import('./PollPanel')
        if (quizHit(res.data, opts)) {
          toast('Correct!', 'success')
        }
      } else {
        toast('Vote failed — try again.', 'error')
      }
    } catch {
      toast('Vote failed — try again.', 'error')
    }
  }
  const handlePollClose = (pollId: number) => setConfirmAction({ kind: 'poll-close', pollId })
  const doPollClose = async (pollId: number) => {
    try {
      const res = await pollApi.close(pollId)
      if (res?.success && res.data) setConvPolls(ps => ps.map(p => p.id === pollId ? res.data : p))
      else toast('Could not close the poll — try again.', 'error')
    } catch {
      toast('Could not close the poll — try again.', 'error')
    }
  }
  const handlePollDelete = (pollId: number) => setConfirmAction({ kind: 'poll-delete', pollId })
  const doPollDelete = async (pollId: number) => {
    try {
      const res = await pollApi.delete(pollId)
      if (res?.success === false) throw new Error('delete failed')
      setConvPolls(ps => ps.filter(p => p.id !== pollId))
    } catch {
      toast('Could not delete the poll — try again.', 'error')
    }
  }
  const handleEventRespond = async (eid: number, r: string) => {
    try {
      const res = await eventApi.respond(eid, r)
      const updated = res?.data && res.data.id ? res.data : null
      if (updated) {
        setConvEvents(es => es.map(e => e.id === eid ? updated : e))
      } else if (currentConversationId) {
        const rl = await eventApi.list(currentConversationId)
        const list = Array.isArray(rl?.data) ? rl.data : (rl?.data?.events || [])
        setConvEvents(list)
      }
    } catch {
      toast('Could not save your response — try again.', 'error')
    }
  }

  // Chronological flow: messages + polls + events interleaved so extras live
  // in the chat itself, not only in the Extras panels. Memoized: rebuilding
  // + sorting on every render wastes frames while typing/scrolling.
  const flowItems: { kind: 'msg' | 'poll' | 'event' | 'deleted'; key: string; created_at?: string | null; msg?: any; poll?: any; event?: any; deletedCount?: number }[] = useMemo(() => collapseDeletedRuns([
    ...currentMsgs.filter((m: any) => m && !isGameMoveMsg(m?.content) && !hiddenIds(currentConversationId).has(m.id)).map((m: any) => ({ kind: 'msg' as const, key: `m-${m.id}`, created_at: m.created_at, msg: m })),
    ...convPolls.filter(Boolean).map((p: any) => ({ kind: 'poll' as const, key: `p-${p.id}`, created_at: p.created_at, poll: p })),
    ...convEvents.filter(Boolean).map((e: any) => ({ kind: 'event' as const, key: `e-${e.id}`, created_at: e.created_at, event: e })),
  ].sort((a, b) => {
    const t = new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    return t !== 0 ? t : (a.key < b.key ? -1 : 1)
  })) as { kind: 'msg' | 'poll' | 'event' | 'deleted'; key: string; created_at?: string | null; msg?: any; poll?: any; event?: any; deletedCount?: number }[], [currentMsgs, convPolls, convEvents, currentConversationId, hiddenTick])

  // Phase 27 unread divider: from the open-time snapshot (stable while
  // viewing; mark-read landing does not move/remove it), positioned at
  // the first loaded unread message. Null when unprovable (see helper).
  const unreadDivider = useMemo(
    () => computeUnreadDivider(
      unreadSnapshot && unreadSnapshot.convId === currentConversationId ? unreadSnapshot : null,
      currentMsgs as any[],
      user?.id,
      !!hasMoreForConv,
    ),
    [unreadSnapshot, currentConversationId, currentMsgs, user?.id, hasMoreForConv],
  )

  const awardActivity = (mine: boolean) => {
    try {
      if (mine) countSent()
      const r = addXp(mine ? 10 : 2)
      if (r.leveledUp) {
        toast(`🎉 Level ${r.level}! You're on fire!`, 'success')
      }
    } catch {}
  }

  const handleSend = async (content: string, attachmentIds?: number[], type?: string, voiceDuration?: number, opts?: { view_once?: boolean, passport?: boolean }) => {
    if (!currentConversationId) return
    if (editTarget) {
      if ((editTarget as any).view_once) { setEditTarget(null); setEditText(''); return }
      await editMessage(editTarget.id, content); setEditTarget(null); setEditText(''); return
    }
    // Slash commands (text-only new sends): /roll, /flip, /8ball, /shrug.
    // Unknown /words stay plain text; /help and bad usage show a hint.
    let body = content
    if (!attachmentIds && (!type || type === 'text')) {
      const slash = parseSlashCommand(content)
      if (slash?.kind === 'hint') { toast(slash.text, 'info'); return }
      if (slash?.kind === 'send') body = slash.text
    }
    try {
      const extra: { voice_duration?: number; view_once?: boolean; passport?: boolean } =
        voiceDuration != null ? { voice_duration: voiceDuration } : {}
      if (opts?.view_once) extra.view_once = true
      if (opts?.passport) extra.passport = true
      await sendMessage(currentConversationId, body, replyTo?.id, attachmentIds, type, extra)
      awardActivity(true)
    }
    catch (e: any) {
      const status = e?.response?.status
      const detail = e?.response?.data?.detail || e?.response?.data?.message || ''
      if (status === 429 && /slow mode/i.test(String(detail))) {
        const m = String(detail).match(/(\d+)s/)
        const wait = m ? parseInt(m[1], 10) : (slowModeSeconds || 10)
        setSlowServerWait(wait)
        toast(`⏳ Slow mode: wait ${wait}s before sending again`, 'error')
        return
      }
      toast('Failed to send — tap the message to retry. ' + (e?.response?.data?.message || e?.message || 'network error'), 'error')
    }
  }

  // Keep the newest AI output visible as it streams/grows, without yanking
  // a user who scrolled up to re-read. Mirrors the message-list behavior.
  useEffect(() => {
    const el = aiResultRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    if (nearBottom) el.scrollTo({ top: el.scrollHeight })
  }, [aiResult?.text])

  const sendChallenge = async (kind: 'ttt' | 'rps' | 'c4' | 'emoji' | 'chess' | 'tod' | 'wc' | 'mys' | 'th' = 'ttt') => {
    if (!currentConversationId) return
    const name = user?.display_name || user?.username || 'Someone'
    if (kind === 'rps') {
      await sendMessage(currentConversationId, `🎮RPS:new\n${name} started rock-paper-scissors — tap your throw!`)
    } else if (kind === 'c4') {
      await sendMessage(currentConversationId, `🎮C4:new\n${name} started Connect Four — tap a column to drop!`)
    } else if (kind === 'emoji') {
      await sendMessage(currentConversationId, `🎮EMOJI:new\n${name} started an emoji movie game — guess the movie!`)
    } else if (kind === 'chess') {
      await sendMessage(currentConversationId, `🎮CHESS:new\n${name} started chess — you play Black, good luck!`)
    } else if (kind === 'tod') {
      await sendMessage(currentConversationId, `🎮TOD:new\n${name} started truth or dare — spin the wheel!`)
    } else if (kind === 'wc') {
      await sendMessage(currentConversationId, `🎮WC:new\n${name} started a word chain — drop the first word!`)
    } else if (kind === 'mys') {
      const packs = ['manor', 'train', 'ship']
      const pack = packs[Math.floor(Math.random() * packs.length)]
      await sendMessage(currentConversationId, `🎮MYS:new:${pack}\n${name} started a murder mystery — who did it? 🕯️`)
    } else if (kind === 'th') {
      toast('New hunt? Open ＋ → 🎮 → 🗺️ Treasure Hunt to hide fresh clues.', 'info')
      return
    } else {
      await sendMessage(currentConversationId, `🎮TTT:new\n${name} started tic-tac-toe — tap a square to join as O!`)
    }
  }

  const handleC4Move = async (challenge: any, col: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    // Marker only — drops stay out of history (filtered above).
    await sendMessage(currentConversationId, `🎮C4:move:${challenge.id}:${col}`)
  }

  const handleRpsThrow = async (challenge: any, choice: RpsChoice) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    // Marker only — throws stay out of history (filtered above).
    await sendMessage(currentConversationId, `🎮RPS:move:${challenge.id}:${choice}`)
  }

  const handleGameMove = async (challenge: any, pos: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    // Marker only — move messages stay out of history (filtered below).
    await sendMessage(currentConversationId, `🎮TTT:move:${challenge.id}:${pos}`)
  }

  const handleChessMove = async (challenge: any, from: number, to: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮CHESS:move:${challenge.id}:${sqName(from)}${sqName(to)}`)
  }

  const handleTodSpin = async (challenge: any, kind: 'truth' | 'dare', index: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮TOD:spin:${challenge.id}:${kind}:${index}`)
  }

  const handleTodDone = async (challenge: any) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮TOD:done:${challenge.id}`)
  }

  const handleWordChain = async (challenge: any, word: string) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    const clean = word.trim().slice(0, 30)
    if (!clean) return
    await sendMessage(currentConversationId, `🎮WC:word:${challenge.id}:${clean}`)
  }

  const handleEmojiGuess = async (challenge: any, guess: string) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    const clean = (guess || '').trim().slice(0, 80)
    if (!clean) return
    // Marker only — guesses stay out of history (filtered below).
    await sendMessage(currentConversationId, `🎮EMOJI:move:${challenge.id}:${clean}`)
  }

  const handleWTState = async (challenge: any, action: 'play' | 'pause' | 'seek', pos: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    const p = Math.max(0, Math.floor(Number(pos) || 0))
    if (action !== 'play' && action !== 'pause' && action !== 'seek') return
    await sendMessage(currentConversationId, `🎮WT:move:${challenge.id}:${action}:${p}`)
  }

  const handleMysClue = async (challenge: any, n: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮MYS:clue:${challenge.id}:${Math.max(0, Math.floor(Number(n) || 0))}`)
  }

  const handleMysAccuse = async (challenge: any, suspect: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮MYS:accuse:${challenge.id}:${Math.max(0, Math.floor(Number(suspect) || 0))}`)
  }

  const handleMysDone = async (challenge: any) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮MYS:done:${challenge.id}`)
  }

  const handleTHFound = async (challenge: any, n: number) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮TH:found:${challenge.id}:${Math.max(0, Math.floor(Number(n) || 0))}`)
  }

  const handleTHDone = async (challenge: any) => {
    if (!currentConversationId || !(challenge.id > 0)) return
    await sendMessage(currentConversationId, `🎮TH:done:${challenge.id}`)
  }

  const handleConvCustomFile = async (f: File | undefined) => {
    if (!f || currentConversationId == null) return
    setConvWpMsg(null)
    try {
      const dataUrl = await imageFileToWallpaper(f)
      setConvCustomUrl(currentConversationId, dataUrl)
      setConvWallpaper(currentConversationId, 'custom')
      setConvWp('custom')
    } catch (e: any) {
      setConvWpMsg(e?.message || 'Could not use image')
    }
    if (convWpFileRef.current) convWpFileRef.current.value = ''
  }

  const removeConvCustom = () => {
    if (currentConversationId == null) return
    try {
      setConvCustomUrl(currentConversationId, null)
    } catch {
      setConvWpMsg('Storage full — custom photo not removed')
      return
    }
    if (convWp === 'custom') {
      setConvWallpaper(currentConversationId, 'default')
      setConvWp(null)
    }
  }

  const toggleChatLock = () => {
    if (currentConversationId == null) return
    const st = useLockStore.getState()
    if (st.lockedIds.includes(currentConversationId)) {
      st.unlockChat(currentConversationId)
      toast('Chat unlocked', 'success')
    } else {
      if (!st.hasPin) {
        toast('Set up an app lock PIN in Settings → Security first', 'error')
        return
      }
      st.lockChat(currentConversationId)
      toast('Chat locked — hidden from the list', 'success')
    }
  }

  const setTimer = async (seconds: number | null) => {
    if (currentConversationId == null) return
    try {
      await convApi.setDisappearing(currentConversationId, seconds)
      await fetchConversations()
      setShowTimer(false)
    } catch (e: any) {
      toast(e.response?.data?.message || 'Could not update timer', 'error')
    }
  }

  const toggleArchive = async () => {
    if (currentConversationId == null) return
    const wasArchived = !!(currentConv as any)?.is_archived
    try {
      await convApi.archive(currentConversationId, !wasArchived)
      await fetchConversations()
      toast(wasArchived ? 'Chat unarchived' : 'Chat archived', 'success')
    } catch (e: any) {
      toast(e.response?.data?.message || 'Could not update archive', 'error')
    }
  }

  const handleRefresh = async () => {
    if (showRefresh) return; setShowRefresh(true)
    try { await fetchConversations(); if (currentConversationId) await fetchMessages(currentConversationId) } catch {}
    setShowRefresh(false)
  }

  const handleSelectDelete = () => {
    if (selectedIds.size === 0) return
    setConfirmAction({ kind: 'selected-delete', count: selectedIds.size })
  }
  const doSelectDelete = async () => {
    try {
      for (const id of selectedIds) { const m = currentMsgs.find((x: any) => x.id === id); if (m && m.sender_id === user?.id) await deleteMessage(id) }
      setSelectedIds(new Set())
    } catch {
      toast('Delete failed — some messages may not have been deleted.', 'error')
    }
  }

  // ─── Loading: conversation selected but not yet found in store ───
  if (currentConversationId && !currentConv) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6">
          <div className="animate-pulse" aria-hidden="true">
            <BrandLogo size={40} />
          </div>
          <p className="text-sm text-muted-foreground">Loading conversation...</p>
        </div>
      </div>
    )
  }

  // ─── Welcome Screen (no conversation selected) ───
  if (!currentConv) {
    return (
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        <header className="chat-header shrink-0">
          <div className="flex items-center gap-3">
            <div className="shrink-0" aria-hidden="true">
              <BrandLogo size={40} />
            </div>
            <div>
              <p className="font-bold text-lg gradient-text">Kronizen</p>
              <p className="text-[11px] text-muted-foreground">Connect. Chat. Share.</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={onThemeToggle} className="icon-btn" title="Toggle theme" aria-label="Toggle theme">
              {resolveTheme(settings.theme, typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches) === 'dark' ? <Sun className="w-[18px] h-[18px]" /> : <Moon className="w-[18px] h-[18px]" />}
            </button>
            <button onClick={onNotifications} className="icon-btn relative" title="Notifications" aria-label={totalUnread > 0 ? `Notifications, ${totalUnread} unread` : 'Notifications'}>
              <Bell className="w-[18px] h-[18px]" />
              {totalUnread > 0 && (
                <span aria-hidden="true" className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-0.5 rounded-full gradient-primary text-[11px] text-white flex items-center justify-center font-bold">{totalUnread}</span>
              )}
            </button>
            <button onClick={onSearch} className="icon-btn" title="Search" aria-label="Search">
              <SearchIcon className="w-[18px] h-[18px]" />
            </button>
            <button onClick={onSaved} className="icon-btn" title="Saved messages" aria-label="Saved messages">
              <Bookmark className="w-[18px] h-[18px]" />
            </button>
            <button onClick={() => window.dispatchEvent(new Event('kb:open-broadcasts'))} className="icon-btn" title="Broadcast lists" aria-label="Broadcast lists">
              <Megaphone className="w-[18px] h-[18px]" />
            </button>
            <button onClick={onSettings} className="icon-btn" title="Settings" aria-label="Settings">
              <SettingsIcon className="w-[18px] h-[18px]" />
            </button>
            <button onClick={onProfile} className="ml-1 cursor-pointer w-11 h-11 flex items-center justify-center rounded-full" aria-label="Profile" title="Profile">
              {user?.avatar_url ? (
                <img src={user.avatar_url} alt="" loading="lazy" decoding="async" className="w-9 h-9 rounded-full object-cover" />
              ) : (
                <div className="w-9 h-9 rounded-full gradient-primary flex items-center justify-center text-white font-bold text-xs">
                  {user?.display_name?.[0] || user?.username?.[0] || 'U'}
                </div>
              )}
            </button>
          </div>
        </header>

        <div className="flex-1 flex flex-col items-center justify-center p-6 min-h-0 overflow-y-auto" style={{ background: 'radial-gradient(ellipse at 50% 30%, rgba(var(--accent-rgb), 0.08) 0%, transparent 60%)' }}>
          <div className="max-w-lg w-full text-center">
            <div className="mx-auto mb-5 animate-float" style={{ width: 88, height: 88, borderRadius: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 8px 40px var(--accent-glow), 0 0 80px var(--accent-subtle)', position: 'relative' }} aria-hidden="true">
              <BrandLogo size={88} />
              <div style={{ position: 'absolute', inset: -3, borderRadius: 27, background: 'linear-gradient(135deg, var(--accent-primary), var(--pink), var(--cyan))', zIndex: -1, opacity: 0.5, filter: 'blur(16px)' }} />
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold mb-2">
              Welcome to <span className="gradient-text">Kronizen</span>
            </h1>
            <p className="text-muted-foreground mb-6 text-sm">
              Start a conversation, share ideas, and stay connected.
            </p>
            <button onClick={onNewChat} className="btn-gradient px-8 py-3 rounded-2xl text-sm font-semibold text-white mb-8">
              Start New Chat +
            </button>
            {/* Phase 19: getting-started checklist, empty accounts only —
                requireEmpty hides it once any conversation exists (and
                while the list loads), so existing users keep the approved
                welcome home exactly as before. */}
            <div className="mb-8 empty:hidden">
              <OnboardingChecklist
                requireEmpty
                onOpenProfile={onProfile}
                onOpenStatus={onOpenStatus}
                onMobileViewChange={onMobileViewChange}
              />
            </div>
            <div className="flex items-center gap-4 mb-6">
              <div className="flex-1 h-px" style={{ background: 'linear-gradient(90deg, transparent, rgba(var(--accent-rgb), 0.3), transparent)' }} />
              <span className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Features</span>
              <div className="flex-1 h-px" style={{ background: 'linear-gradient(90deg, transparent, rgba(var(--accent-rgb), 0.3), transparent)' }} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[
                { icon: MessageSquare, label: 'Messaging', desc: 'Real-time chats', gradient: 'linear-gradient(135deg, hsl(262 83% 58%), hsl(199 89% 48%))' },
                { icon: Users, label: 'Groups', desc: 'Team conversations', gradient: 'linear-gradient(135deg, hsl(142 76% 36%), hsl(199 89% 48%))' },
                { icon: Phone, label: 'Calls', desc: 'Voice & video', gradient: 'linear-gradient(135deg, hsl(38 92% 50%), hsl(0 84% 60%))' },
                { icon: Shield, label: 'Secure', desc: 'Private & encrypted', gradient: 'linear-gradient(135deg, hsl(262 83% 58%), hsl(330 81% 60%))' },
              ].map(({ icon: Icon, label, desc, gradient }, i) => (
                <div key={i} className="feature-card animate-slide-up" style={{ animationDelay: `${i * 0.08}s` }}>
                  <div className="feature-card-icon" style={{ background: gradient }}>
                    <Icon className="w-5 h-5 text-white" />
                  </div>
                  <h2 className="font-semibold text-xs mb-1">{label}</h2>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">{desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ─── Active Conversation ───
  return (
    <DragDropZone onFilesUploaded={(ids: number[]) => { if (ids.length > 0) handleSend('', ids) }}>
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-background">
        <ChatHeader
          conv={currentConv}
          currentUserId={user?.id}
          onBack={onBack}
          onInfo={onGroupInfo}
          onCall={onCall}
          onMute={onMute}
          muted={isMuted}
          onSearch={onSearch}
          handleRefresh={handleRefresh}
          onAi={() => setAiPanelOpen(!aiPanelOpen)}
          onAgent={onAgent}
          onTheme={onTheme}
          onSettings={onSettings}
          autoTranslateOn={!!autoTrLang}
          onExtras={(key: string) => {
            if (key === 'polls') setShowPolls(true)
            else if (key === 'events') setShowEvents(true)
            else if (key === 'pinned') setShowPinned(true)
            else if (key === 'schedule') setShowSchedule(true)
            else if (key === 'insights') setShowInsights(true)
            else if (key === 'draw') setShowDraw(true)
            else if (key === 'autoreply') setShowAutoReply((v) => !v)
            else if (key === 'autotranslate') toggleAutoTr()
            else if (key === 'export') exportChat()
            else if (key === 'wallpaper') setShowWallpaper((v) => !v)
            else if (key === 'lock') toggleChatLock()
            else if (key === 'timer') setShowTimer((v) => !v)
            else if (key === 'archive') toggleArchive()
          }}
        />

        {!!(currentConv as any)?.is_group && groupRoom && groupRoom.id !== groupJoinedId && (
          <button
            onClick={() =>
              useGroupCallStore.getState().join(groupRoom, (currentConv as any)?.title || 'Group call')
            }
            className="mx-3 mt-2 min-h-[44px] px-3 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 text-sm font-medium flex items-center justify-center gap-2 shrink-0"
          >
            📞 Group {groupRoom.call_type} call in progress — tap to join
          </button>
        )}

        {showWallpaper && currentConversationId && (
          <div className="px-3 py-2 border-b border-border shrink-0">
            <p className="text-xs text-muted-foreground">Chat wallpaper — this conversation only</p>
            <div className="flex gap-2 overflow-x-auto mt-2 pb-1">
              <button
                onClick={() => { setConvWallpaper(currentConversationId, 'default'); setConvWp(null) }}
                aria-pressed={!convWp}
                className={`shrink-0 h-12 min-w-[72px] px-2 rounded-xl border text-xs bg-muted hover:bg-accent transition ${!convWp ? 'border-primary ring-2 ring-primary/40' : 'border-transparent'}`}
              >
                Global
              </button>
              {WALLPAPERS.map((w) => (
                <button
                  key={w.id}
                  onClick={() => { setConvWallpaper(currentConversationId, w.id); setConvWp(w.id) }}
                  aria-label={`${w.label} wallpaper`}
                  aria-pressed={convWp === w.id}
                  className={`shrink-0 settings-wallpaper-btn h-12 min-w-[72px] p-1.5 ${w.className ?? ''} ${convWp === w.id ? 'active' : ''}`}
                  style={w.css}
                  title={w.label}
                >
                  <span className="text-[11px] bg-card/80 px-1.5 py-0.5 rounded">{w.label}</span>
                </button>
              ))}
              <button
                onClick={() => convWpFileRef.current?.click()}
                className={`shrink-0 settings-wallpaper-btn h-12 min-w-[72px] p-1.5 overflow-hidden ${convWp === 'custom' ? 'active' : ''}`}
                style={getConvCustomUrl(currentConversationId) ? { backgroundImage: `url(${getConvCustomUrl(currentConversationId)})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}
                title="Upload a custom wallpaper for this chat"
              >
                <span className="text-[11px] bg-card/80 px-1.5 py-0.5 rounded">Custom</span>
              </button>
              <button
                onClick={() => setShowArt(true)}
                className="shrink-0 settings-wallpaper-btn h-12 min-w-[72px] p-1.5 gradient-primary"
                title="Generate an AI wallpaper for this chat"
              >
                <span className="text-[11px] text-white px-1.5 py-0.5 rounded">✨ AI art</span>
              </button>
            </div>
            <input ref={convWpFileRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleConvCustomFile(e.target.files?.[0])} />
            <div className="flex items-center gap-2 mt-1.5">
              {getConvCustomUrl(currentConversationId) && (
                <button onClick={removeConvCustom} className="min-h-[44px] px-2 -ml-2 text-[11px] text-muted-foreground hover:text-destructive">
                  Remove custom
                </button>
              )}
              {convWpMsg && <span className="text-[11px] text-destructive">{convWpMsg}</span>}
            </div>
            <p className="text-xs text-muted-foreground mt-2">Chat accent — this conversation only</p>
            <div className="flex gap-2 overflow-x-auto mt-1.5 pb-1 items-center">
              <button
                onClick={() => { setConvAccent(currentConversationId, null); setConvAccentState(null) }}
                aria-pressed={!convAccent}
                className={`shrink-0 px-3 min-h-[44px] rounded-xl border text-xs bg-muted hover:bg-accent transition ${!convAccent ? 'border-primary ring-2 ring-primary/40' : 'border-transparent'}`}
              >
                Global
              </button>
              {ACCENTS.map((a) => (
                <button
                  key={a.id}
                  onClick={() => { setConvAccent(currentConversationId, a.id); setConvAccentState(a.id) }}
                  aria-label={`${a.id} accent`}
                  aria-pressed={convAccent === a.id}
                  className={`settings-accent-dot shrink-0 ${a.color} ${convAccent === a.id ? 'active' : ''}`}
                  title={a.id}
                />
              ))}
            </div>
          </div>
        )}

        {(currentConv as any)?.disappearing_seconds ? (
          <div className="px-3 py-1.5 border-b border-border shrink-0 flex items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
            <span>⏲</span>
            <span>Disappearing messages: {timerLabel((currentConv as any).disappearing_seconds)} — new messages vanish</span>
          </div>
        ) : null}

        {showTimer && currentConversationId && (
          <div className="px-3 py-2 border-b border-border shrink-0">
            <p className="text-xs text-muted-foreground">Disappearing messages — auto-delete new messages after</p>
            <div className="flex gap-2 overflow-x-auto mt-2 pb-1">
              {TIMER_OPTIONS.map((o) => (
                <button
                  key={o.id}
                  onClick={() => setTimer(o.seconds)}
                  aria-pressed={((currentConv as any)?.disappearing_seconds || null) === o.seconds}
                  className={`shrink-0 px-3 min-h-[44px] rounded-xl border text-xs transition ${
                    ((currentConv as any)?.disappearing_seconds || null) === o.seconds
                      ? 'border-primary ring-2 ring-primary/40 bg-primary/10 font-medium'
                      : 'bg-muted hover:bg-accent border-transparent'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {showMessageSearch && (
          <div className="px-3 py-2 border-b border-border shrink-0" style={{ background: 'rgba(var(--accent-rgb), 0.06)' }}>
            <div className="flex items-center gap-2">
              <SearchIcon className="w-4 h-4 text-muted-foreground shrink-0" />
              <input
                autoFocus
                value={messageSearch || ''}
                onChange={e => setMessageSearch(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') runMessageSearch()
                  if (e.key === 'Escape') onCloseSearch?.()
                }}
                placeholder="Search in this conversation..."
                aria-label="Search in this conversation"
                className="flex-1 min-w-0 min-h-[44px] px-3 py-2 rounded-xl bg-muted text-base outline-none"
              />
              {!!messageSearch && (
                <button onClick={() => { setMessageSearch(''); setSearchResults([]); setSearched(false) }} className="p-1.5 hover:bg-muted rounded-full" aria-label="Clear search">
                  <X className="w-4 h-4" />
                </button>
              )}
              <button onClick={() => onCloseSearch?.()} className="p-1.5 hover:bg-muted rounded-full" aria-label="Close search">
                <X className="w-4 h-4" />
              </button>
            </div>
            {searchLoading && <p className="text-xs text-muted-foreground mt-2 px-1">Searching...</p>}
            {!searchLoading && searched && searchResults.length === 0 && (
              <p className="text-xs text-muted-foreground mt-2 px-1">No messages match “{messageSearch}”.</p>
            )}
            {searchResults.length > 0 && (
              <div className="mt-2 space-y-1 max-h-52 overflow-y-auto">
                <p className="text-[11px] text-muted-foreground px-1">{searchResults.length} result{searchResults.length === 1 ? '' : 's'} — tap to jump</p>
                {searchResults.map((m: any) => (
                  <button key={m.id} onClick={() => jumpToMessage(m)} className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-muted flex items-center gap-2 min-w-0">
                    <span className="text-xs font-medium text-primary shrink-0 max-w-[90px] truncate">{m.sender_display_name || m.sender_username || 'Unknown'}</span>
                    <span className="text-xs truncate flex-1">{m.is_encrypted ? '🔒 Encrypted message' : <HighlightedText text={(prettyPreview(m.content) || '').slice(0, 80)} query={messageSearch || ''} />}</span>
                    <span className="text-[11px] text-muted-foreground shrink-0">{m.created_at ? formatTime(m.created_at) : ''}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {typingNames && (
          <div className="px-4 py-1.5 text-xs text-muted-foreground glass-subtle shrink-0">
            <span className="font-medium">{typingNames}</span> is typing
            <span className="typing-dots ml-1"><span /><span /><span /></span>
          </div>
        )}

        {selectedIds.size > 0 && (
          <div className="px-3 py-2 gradient-primary text-white flex items-center justify-between text-sm shrink-0">
            <span>{selectedIds.size} selected</span>
            <div className="flex gap-2">
              <button onClick={handleSelectDelete} className="px-3 py-1 rounded-full bg-white/20 text-xs">Delete</button>
              <button onClick={() => setSelectedIds(new Set())} className="px-3 py-1 rounded-full bg-white/20 text-xs">Cancel</button>
            </div>
          </div>
        )}

        {editTarget && (
          <div className="px-3 py-2 bg-warning/10 border-b border-border flex items-center justify-between text-sm shrink-0">
            <span>Editing: <span className="font-medium">{editTarget.content?.slice(0, 40)}</span></span>
            <button onClick={() => { setEditTarget(null); setEditText('') }} className="px-3 py-1 rounded-full bg-muted border border-border text-xs">Cancel</button>
          </div>
        )}

        <div className="phase15-scroll-progress" aria-hidden="true"><span style={{ transform: `scaleX(${scrollProgress})` }} /></div>
        <div className={`message-list flex-1 overflow-y-auto relative min-h-0 isolate z-0 ${convWallpaperView(currentConversationId, (settings as any)?.chat_wallpaper).className}`} ref={listRef} onScroll={handleMessageScroll} style={Object.assign({}, convWallpaperView(currentConversationId, (settings as any)?.chat_wallpaper).style, convAccent ? getAccentVars(convAccent) : null)} data-fontsize={settings.chat_font_size} data-density={settings.message_density} data-bubble={settings.bubble_style}
          onTouchStart={(e) => {
            if (e.touches.length === 2) {
              const [a, b] = [e.touches[0], e.touches[1]]
              pinchRef.current = { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), done: false }
            }
          }}
          onTouchMove={(e) => {
            const pinch = pinchRef.current
            if (!pinch || pinch.done || e.touches.length !== 2) return
            const [a, b] = [e.touches[0], e.touches[1]]
            const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
            const step = pinchFontStep(dist / Math.max(1, pinch.dist))
            if (step !== 0) {
              pinch.done = true
              const sizes = ['small', 'medium', 'large'] as const
              const next = sizes[Math.min(2, Math.max(0, sizes.indexOf(settings.chat_font_size) + step))]
              if (next !== settings.chat_font_size) {
                void settings.update({ chat_font_size: next })
                hapticTick(10)
                useToastStore.getState().push(`Message text: ${next}`, 'success')
              }
            }
          }}
          onTouchEnd={() => { pinchRef.current = null }}
        >
          {isCurrentLoading && (
            <div className="sticky top-0 z-10 flex justify-center py-2">
              <span className="text-xs px-3 py-1 rounded-full glass animate-pulse">Loading older...</span>
            </div>
          )}
          {hasMoreForConv && (
            <div className="text-center py-2">
              <button onClick={() => fetchMessages(currentConversationId!, currentMsgs[0]?.id)} className="text-xs px-3 py-1 rounded-full glass hover:opacity-80 transition-opacity">Load older</button>
            </div>
          )}
          {!isCurrentLoading && currentMsgs.length === 0 && !announceLocked && (
            <div className="flex flex-col items-center text-center px-6 pt-10 pb-4">
              <span className="w-12 h-12 rounded-2xl kryzen-accent-gradient flex items-center justify-center shadow-lg">
                <Sparkles className="w-5 h-5 text-white" aria-hidden="true" />
              </span>
              <p className="mt-3 text-sm font-semibold">Start the conversation</p>
              <p className="text-xs text-muted-foreground mt-1 max-w-[260px]">Nothing here yet — break the ice with a ready-made starter.</p>
              <button
                onClick={() => setShowIce(true)}
                className="mt-3 px-5 h-11 rounded-full btn-primary text-sm font-semibold inline-flex items-center gap-1.5"
              >
                <Sparkles className="w-4 h-4" aria-hidden="true" /> Break the ice
              </button>
              <p className="mt-3 text-[11px] text-muted-foreground/80 max-w-[280px]">
                Or just say hello below — attach a photo, or tap ＋ for games, effects and more.
              </p>
            </div>
          )}
          <div className="pt-2 pb-8 px-2 sm:px-4">
            {flowItems.map((item, idx) => {
              if (!item) return null
              const prev = flowItems[idx - 1]
              const prevDate = prev?.created_at ? new Date(prev.created_at).toDateString() : null
              const itemDate = item?.created_at ? new Date(item.created_at).toDateString() : null
              const showDateSep = prevDate !== itemDate
              const dateSep = showDateSep && itemDate ? (
                <div className="flex items-center gap-3 my-4">
                  <div className="flex-1 h-px bg-border/50" />
                  <span className="text-[11px] text-muted-foreground font-medium px-2 py-0.5 rounded-full bg-surface-2/50">{new Date(item.created_at as string).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                  <div className="flex-1 h-px bg-border/50" />
                </div>
              ) : null
              if (item.kind === 'deleted') {
                return (
                  <div key={item.key} id={item.msg?.id ? `msg-${item.msg.id}` : undefined} className="min-w-0 max-w-full overflow-x-clip">
                    {dateSep}
                    <div className="flex justify-center mb-3 px-2">
                      <span className="text-[11px] italic text-muted-foreground/80 px-2.5 py-1 rounded-full bg-muted/60 border border-dashed border-border/60">
                        {item.deletedCount} messages deleted
                      </span>
                    </div>
                  </div>
                )
              }
              if (item.kind === 'poll' && item.poll) {
                const poll = item.poll
                return (
                  <div key={item.key} className="min-w-0 max-w-full overflow-x-clip">
                    {dateSep}
                    <div className="mb-3 px-2 sm:px-4 min-w-0 w-full max-w-[26rem] overflow-hidden">
                      <p className="text-[11px] font-semibold text-primary mb-1 truncate">📊 Poll • {poll.creator_name || 'Unknown'}</p>
                      <PollCard poll={poll} userId={user?.id} onVote={handlePollVote} onDelete={handlePollDelete} onClosePoll={poll.creator_id === user?.id ? handlePollClose : undefined} />
                    </div>
                  </div>
                )
              }
              if (item.kind === 'event' && item.event) {
                const ev = item.event
                return (
                  <div key={item.key} className="min-w-0 max-w-full overflow-x-clip">
                    {dateSep}
                    <div className="mb-3 px-2 sm:px-4 min-w-0 w-full max-w-[26rem] overflow-hidden">
                      <p className="text-[11px] font-semibold text-primary mb-1 truncate">📅 Event • {ev.creator_name || 'Unknown'}</p>
                      <EventCard ev={ev} userId={user?.id ?? 0} onRespond={handleEventRespond} />
                    </div>
                  </div>
                )
              }
              const msg = item.msg
              if (!msg) return null
              const prevMsg = prev?.kind === 'msg' ? prev.msg : undefined
              const next = flowItems[idx + 1]
              const nextMsg = next?.kind === 'msg' ? next.msg : undefined
              const isOwn = msg.sender_id === user?.id
              const showAvatar = !!currentConv?.is_group && (!prevMsg || prevMsg.sender_id !== msg.sender_id)
              const isLastInGroup = !nextMsg || nextMsg.sender_id !== msg.sender_id || (nextMsg && new Date(nextMsg.created_at).getTime() - new Date(msg.created_at).getTime() > 300000)
              return (
                <div key={item.key} id={`msg-${msg.id}`} className={`min-w-0 max-w-full overflow-x-clip ${flashId === msg.id ? 'msg-flash rounded-xl' : ''}`}>
                  {dateSep}
                  {unreadDivider && unreadDivider.firstUnreadId === msg.id && (
                    <div className="flex items-center gap-3 my-4" role="separator" aria-label={unreadDividerLabel(unreadDivider.count)}>
                      <div className="flex-1 h-px bg-primary/40" />
                      <span className="text-[11px] font-semibold text-primary px-2.5 py-0.5 rounded-full bg-primary/10 border border-primary/25">{unreadDividerLabel(unreadDivider.count)}</span>
                      <div className="flex-1 h-px bg-primary/40" />
                    </div>
                  )}
                  <div className={isLastInGroup ? 'mb-3' : 'mb-0.5'}>
                    <MessageBubble
                      msg={msg}
                      isOwn={!!isOwn}
                      isGroup={!!currentConv?.is_group}
                      showAvatar={showAvatar}
                      onReply={(m: any) => setReplyTo(replyTargetForMessage(m, {
                        currentUserId: user?.id,
                        currentUserName: user?.display_name || user?.username,
                        isGroup: !!currentConv?.is_group,
                        conversationTitle: (currentConv as any)?.title || (currentConv as any)?.name,
                        members: (currentConv as any)?.members || [],
                      }))}
                      onEdit={(m: any) => { if (m.is_encrypted || m.view_once) return; setEditTarget(m); setEditText(m.content || '') }}
                      onDelete={(m: any) => setDeleteTarget(m)}
                      onReact={onReact}
                      onCopy={(t: string) => navigator.clipboard.writeText(t)}
                      onForward={(m: any) => setForwardMsg(m)}
                      onSave={onSave}
                      onReport={(m: any) => setReportTarget(m)}
                      onSelect={(m: any) => setSelectedIds((s: Set<number>) => { const n = new Set(s); if (n.has(m.id)) n.delete(m.id); else n.add(m.id); return n })}
                      isSelected={selectedIds.has(msg.id)}
                      selectionActive={selectedIds.size > 0}
                      onImageClick={(url: string, name: string, all: any[], idx: number) => setLightbox({ images: all, idx })}
                      savedIds={savedIds}
                      onPin={onPin}
                      onAIAction={onAIAction}
                      onRetry={(m: any) => retryMessage(m.id)}
                      onPassportJourney={(m: any) => setPassportMid(m.id)}
                      onTranslateAction={handleTranslateClick}
                      onMobileMore={(m: any) => onMobileMore(m)}
                      gameMsgs={currentMsgs}
                      onGameMove={handleGameMove}
                      onGameRematch={(kind) => sendChallenge(kind)}
                      onRpsThrow={handleRpsThrow}
                      onC4Move={handleC4Move}
                      onChessMove={handleChessMove}
                      onTodSpin={handleTodSpin}
                      onTodDone={handleTodDone}
                      onWordChain={handleWordChain}
                      onWTState={handleWTState}
                      onMysClue={handleMysClue}
                      onMysAccuse={handleMysAccuse}
                      onMysDone={handleMysDone}
                      onTHFound={handleTHFound}
                      onTHDone={handleTHDone}
                      onEmojiGuess={handleEmojiGuess}
                      onContactChat={(u: any) => onNewChat?.({ id: u.user_id, username: u.username, display_name: u.display_name, avatar_url: u.avatar_url })}
                      convTitle={(currentConv as any)?.title || 'Chat'}
                      autoTranslateLang={autoTrLang}
                    />
                  </div>
                </div>
              )
            })}
          </div>
          {showNewIndicator && (
            <button onClick={() => scrollToBottom(true)} className="sticky bottom-4 z-10 self-center min-h-[44px] px-4 py-2 rounded-full btn-gradient text-xs font-semibold text-white shadow-lg mx-auto block w-fit">
              ↓ New messages
            </button>
          )}
        </div>

        {aiResult && (
          <div className="mx-2 mb-2 p-3 rounded-xl glass-subtle flex items-start gap-3 animate-slide-up shrink-0">
            <div className="shrink-0 w-8 h-8 rounded-lg gradient-primary flex items-center justify-center"><Bot className="w-4 h-4 text-white" /></div>
            <div className="flex-1 min-w-0">
              <p className="text-[11px] gradient-text font-semibold mb-1 uppercase tracking-wide">
                Kronizen AI · {aiResult.action}
                {aiResult.provider === 'mock' && (
                  <span className="ml-1.5 normal-case font-medium text-amber-400/90" title="Answering from built-in tips. Set a live AI model on the server for real answers.">• offline tips</span>
                )}
              </p>
              <div ref={aiResultRef} className="max-h-[38vh] min-h-0 overflow-y-auto overscroll-contain touch-pan-y pr-1">
                <Suspense fallback={<p className="text-sm whitespace-pre-wrap break-words">{aiResult.text}</p>}>
                  <AiMarkdown text={aiResult.text} />
                </Suspense>
              </div>
            </div>
            <button onClick={() => setAiResult(null)} className="shrink-0 icon-btn" aria-label="Dismiss AI result"><X className="w-4 h-4" /></button>
          </div>
        )}

        {aiPanelOpen && (
          <>
            <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden" onClick={() => setAiPanelOpen(false)} />
            <div className="fixed bottom-[88px] right-3 left-3 sm:left-auto sm:w-[360px] z-50 p-4 rounded-2xl glass-strong shadow-2xl animate-slide-up flex flex-col gap-3 max-h-[65vh] overflow-hidden">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm flex items-center gap-2">
                  <span className="w-7 h-7 rounded-lg gradient-primary flex items-center justify-center text-white"><Sparkles className="w-3.5 h-3.5" /></span>
                  Kronizen AI
                </h4>
                <button onClick={() => setAiPanelOpen(false)} className="icon-btn" aria-label="Close Kronizen AI panel"><X className="w-4 h-4" /></button>
              </div>
              <p className="text-xs text-muted-foreground">Choose a contextual action.</p>
              <div className="grid grid-cols-1 gap-2 overflow-y-auto pr-1 overscroll-contain">
                {[
                  { action: 'summarize', label: 'Summarize conversation', icon: Sparkles },
                  { action: 'explain', label: 'Explain message', icon: FileText },
                  { action: 'translate', label: 'Translate message', icon: Languages },
                  { action: 'rewrite', label: 'Rewrite message', icon: Edit3 },
                  { action: 'reply', label: 'Generate reply', icon: Reply },
                  { action: 'extract-tasks', label: 'Extract tasks', icon: FileText },
                  { action: 'unread-summary', label: 'Summarize unread', icon: Bookmark }
                ].map(({ action, label, icon: Icon }) => (
                  <button
                    key={action}
                    onClick={() => {
                      if (action === 'translate') {
                        handleTranslateClick('panel')
                      } else {
                        handleAiPanelAction(action)
                      }
                      setAiPanelOpen(false)
                    }}
                    className="min-h-[48px] py-2.5 px-3 rounded-xl glass-subtle hover:bg-primary/10 text-sm text-left flex items-center gap-2 border border-border/50 transition-all active:scale-[0.98]"
                  >
                    <Icon className="w-4 h-4 text-primary" /> {label}
                  </button>
                ))}
              </div>
              {aiLoading && <p className="text-xs text-muted-foreground animate-pulse flex items-center gap-2"><span className="w-2 h-2 bg-primary rounded-full animate-bounce" /> Thinking...</p>}
              {aiError && <p className="text-xs text-destructive">Error: {aiError}</p>}
            </div>
          </>
        )}

        {showLanguageSelector && (
          <>
            <div className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm lg:hidden" onClick={onCloseLanguageSelector} />
            <div className="fixed bottom-[88px] right-3 left-3 sm:left-auto sm:w-[360px] z-50 p-4 rounded-2xl glass-strong shadow-2xl animate-slide-up flex flex-col gap-3 max-h-[65vh] overflow-hidden">
              <div className="flex items-center justify-between">
                <h4 className="font-semibold text-sm flex items-center gap-2">
                  <span className="w-7 h-7 rounded-lg gradient-primary flex items-center justify-center text-white"><Globe className="w-3.5 h-3.5" /></span>
                  Select Language
                </h4>
                <button onClick={onCloseLanguageSelector} className="icon-btn" aria-label="Close language selector"><X className="w-4 h-4" /></button>
              </div>
              <p className="text-xs text-muted-foreground">Choose target language for translation.</p>
              <div className="flex-1 overflow-y-auto pr-1 overscroll-contain space-y-1 max-h-[50vh]">
                {languagesLoading ? (
                  <div className="flex items-center justify-center py-4">
                    <span className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                  </div>
                ) : (
                  languages.map((lang) => (
                    <button
                      key={lang.code}
                      onClick={() => handleLanguageSelect(lang.code, lang.name)}
                      className="min-h-[48px] py-2.5 px-3 rounded-xl glass-subtle hover:bg-primary/10 text-sm text-left flex items-center justify-between border border-border/50 transition-all active:scale-[0.98]"
                    >
                      <span className="flex items-center gap-2">
                        <span className="text-lg">{lang.code === 'en' ? '🇺🇸' : lang.code === 'es' ? '🇪🇸' : lang.code === 'fr' ? '🇫🇷' : lang.code === 'de' ? '🇩🇪' : lang.code === 'it' ? '🇮🇹' : lang.code === 'pt' ? '🇵🇹' : lang.code === 'ru' ? '🇷🇺' : lang.code === 'zh' ? '🇨🇳' : lang.code === 'ja' ? '🇯🇵' : lang.code === 'ko' ? '🇰🇷' : lang.code === 'ar' ? '🇸🇦' : lang.code === 'hi' ? '🇮🇳' : lang.code === 'ta' ? '🇮🇳' : '🌐'}</span>
                        <span className="font-medium">{lang.name}</span>
                        {lang.native !== lang.name && <span className="text-xs text-muted-foreground">({lang.native})</span>}
                      </span>
                      <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    </button>
                  ))
                )}
              </div>
            </div>
          </>
        )}

        <EffectOverlay />

        {showArt && currentConversationId && (
          <AiArtDialog
            cta="Set wallpaper"
            onClose={() => setShowArt(false)}
            onPick={(url) => {
              setConvCustomUrl(currentConversationId, url)
              setConvWallpaper(currentConversationId, 'custom')
              setConvWp('custom')
              setShowArt(false)
            }}
          />
        )}

        {showIce && currentConversationId && (
          <IcebreakerSheet
            conversationId={currentConversationId}
            onClose={() => setShowIce(false)}
            onUsed={() => {}}
          />
        )}

        {showDraw && currentConv && (
          <LuckyDraw
            members={(currentConv as any).members || []}
            meId={user?.id}
            onClose={() => setShowDraw(false)}
            onAnnounce={(winnerName) => handleSend(`🎉 Lucky draw winner: ${winnerName}!`)}
          />
        )}

        {showAutoReply && currentConversationId && (
          <div className="px-3 py-2 border-b border-border shrink-0">
            <p className="text-xs text-muted-foreground">Auto-reply — this conversation only</p>
            <p className="text-[11px] text-muted-foreground mt-0.5">Replies once per hour to new messages while the app is open.</p>
            <label className="flex items-center gap-2.5 mt-2 cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={autoReplyOn}
                onChange={(e) => {
                  const next = setAutoReply(currentConversationId, { on: e.target.checked })
                  setAutoReplyOn(next.on)
                }}
                className="w-4 h-4 accent-primary"
              />
              <span className="text-sm">Reply automatically when I&apos;m away</span>
            </label>
            <label htmlFor="autoreply-text" className="sr-only">Auto-reply message</label>
            <textarea
              id="autoreply-text"
              value={autoReplyText}
              onChange={(e) => {
                setAutoReplyText(e.target.value)
                setAutoReply(currentConversationId, { text: e.target.value })
              }}
              rows={2}
              maxLength={500}
              placeholder="Your away message…"
              aria-label="Away message"
              className="mt-1.5 w-full px-3 py-2 rounded-xl bg-muted text-sm outline-none resize-none focus:border-primary/60 border border-transparent"
            />
          </div>
        )}

        {reportTarget && (
          <ReportDialog
            messageId={reportTarget.id}
            onClose={() => setReportTarget(null)}
          />
        )}

        {passportMid != null && (
          <PassportModal
            messageId={passportMid}
            onClose={() => setPassportMid(null)}
          />
        )}

        {confirmAction && (
          <ConfirmDialog
            title={
              confirmAction.kind === 'poll-close' ? 'Close this poll?'
              : confirmAction.kind === 'poll-delete' ? 'Delete this poll?'
              : `Delete ${confirmAction.count} selected message${confirmAction.count === 1 ? '' : 's'}?`
            }
            body={
              confirmAction.kind === 'poll-close' ? 'No more votes will be accepted.'
              : confirmAction.kind === 'poll-delete' ? 'This poll and its votes will be removed.'
              : 'Only your own selected messages are deleted for everyone.'
            }
            confirmLabel={confirmAction.kind === 'poll-close' ? 'Close poll' : 'Delete'}
            onCancel={() => setConfirmAction(null)}
            onConfirm={() => {
              const action = confirmAction
              setConfirmAction(null)
              if (action.kind === 'poll-close') void doPollClose(action.pollId)
              else if (action.kind === 'poll-delete') void doPollDelete(action.pollId)
              else void doSelectDelete()
            }}
          />
        )}

        {deleteTarget && (          <DeleteDialog
            onForMe={() => {
              if (currentConversationId != null) {
                hideMessage(currentConversationId, deleteTarget.id)
                useChatStore.getState().bumpHiddenTick()
              }
            }}
            onForEveryone={() => {
              deleteMessage(deleteTarget.id).catch(() => toast('Delete failed', 'error'))
            }}
            onClose={() => setDeleteTarget(null)}
          />
        )}

        {announceLocked && (
          <p className="mx-3 mb-2 text-xs text-center px-3 py-2 rounded-xl bg-amber-500/10 text-amber-600">Only admins can send messages in this group</p>
        )}
        {!!(currentConv as any)?.is_group && !!slowModeSeconds && !slowExempt && (
          <p className="mx-3 mb-2 text-xs text-center px-3 py-1.5 rounded-xl bg-muted text-muted-foreground">
            {slowRemaining > 0 ? `⏳ Slow mode: wait ${slowRemaining}s before sending` : `⏳ Slow mode on: 1 message per ${slowModeSeconds >= 60 ? `${slowModeSeconds/60}m` : `${slowModeSeconds}s`}`}
          </p>
        )}
        {!!(currentConv as any)?.is_group && (currentConv as any)?.pet && (
          <div role="group" tabIndex={0} data-testid="mood-status-row" className="mood-status-row px-3 py-1.5 flex flex-nowrap items-center justify-start sm:justify-center gap-1.5 text-xs text-muted-foreground shrink-0 relative z-0 max-w-full overflow-x-auto bg-[var(--bg-primary)] border-t border-white/[0.04]" aria-label="Group pet, mood and weather. Scroll horizontally if needed.">
            <span className="mood-status-pill inline-flex shrink-0 whitespace-nowrap items-center gap-1 px-2.5 py-1 rounded-full bg-muted" title={`${(currentConv as any).pet.name} · ${(currentConv as any).pet.stage}`}>
              <span aria-hidden="true" className="shrink-0">{(currentConv as any).pet.emoji}</span>
              <span className="font-semibold text-foreground truncate max-w-[110px]">{(currentConv as any).pet.name}</span>
              <span className="opacity-70 shrink-0">· {(currentConv as any).pet.stage}</span>
            </span>
            <span className="mood-status-pill inline-flex shrink-0 whitespace-nowrap items-center gap-1 px-2.5 py-1 rounded-full bg-muted" title={petMoodNow.label}>
              <span aria-hidden="true" className="shrink-0">{petMoodNow.emoji}</span>
              <span className="truncate">{petMoodNow.label}</span>
            </span>
            <span className="mood-status-pill inline-flex shrink-0 whitespace-nowrap items-center gap-1 px-2.5 py-1 rounded-full bg-muted" title={weather.label}>
              <span aria-hidden="true" className="shrink-0">{weather.emoji}</span>
              <span className="truncate">{weather.label}</span>
            </span>
          </div>
        )}
        <MessageComposer
          onSend={handleSend}
          onTyping={() => {}}
          conversationId={currentConv.id}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          disabled={announceLocked}
        />
      </div>
    </DragDropZone>
  )
}
