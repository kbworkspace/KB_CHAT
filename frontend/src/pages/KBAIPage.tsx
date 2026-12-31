import { useState, useRef, useEffect, lazy, Suspense, Fragment } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft, Send, Trash2, Copy, Check, Square, Image as ImageIcon,
  Download, Paperclip, X, Search, MessageCircle, History, Plus, RotateCcw, ChevronDown,
  Mic, Volume2, Share2, Pin, Pencil,
} from 'lucide-react'
import { aiApi, agentApi } from '../services/api'
import { IMAGE_MODELS, type ImageModelId } from '../components/AiArtDialog'
import { useAuthStore } from '../store/auth'
import { useFocusTrap } from '../hooks/useDismiss'
import {
  AI_LIMITS, AI_PROMPT_LIBRARY, agentConvKey, readAgentConvId,
  normalizeAiMessages, normalizeAiConversations, groupAiConversations, filterAiConversations,
  validateAiAttachment, isAudioFile, aiStatusLabel, aiErrorMessage,
  aiFollowUps, aiChatToMarkdown, sortAiConversations,
  type AiMode, type AiConversationSummary,
} from '../utils/ai'
import {
  voiceInputSupported, startVoiceInput, readVoiceLang, saveVoiceLang,
  nextVoiceLang, voiceLangLabel, voiceLangShort,
  type VoiceLang, type VoiceSession,
} from '../utils/voiceInput'
import { speechSupported, speakText, stopSpeak } from '../utils/speech'

// Split the markdown renderer out of the route chunk; plain text shows first.
const AiMarkdown = lazy(() => import('../components/AiMarkdown'))
import { AiFace } from '../components/AiFace'
import { AiSuggestions } from '../components/AiSuggestions'

interface SmartHit { id: number; content: string; sender: string; conversation: string; conversation_id: number; created_at: string | null }
interface Message { role: 'user' | 'assistant'; content: string; timestamp: Date; imageUrl?: string; fileName?: string; note?: string; hits?: SmartHit[] }

const HISTORY_CAP = 50

function loadHistory(userId: string | number | undefined): Message[] {
  if (userId == null) return []
  try {
    const raw = localStorage.getItem(`kb_ai_history_${userId}`)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr
      .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-HISTORY_CAP)
      .map((m: any) => ({
        role: m.role,
        content: m.content,
        timestamp: m.timestamp ? new Date(m.timestamp) : new Date(),
        ...(typeof m.imageUrl === 'string' ? { imageUrl: m.imageUrl } : {}),
        ...(typeof m.fileName === 'string' ? { fileName: m.fileName } : {}),
        ...(Array.isArray(m.hits) ? { hits: m.hits.filter((h: any) => h && typeof h.conversation_id === 'number') } : {}),
      }))
  } catch {
    return []
  }
}

/** Generated image with load-failure fallback (free backend can 500 when busy). */
function GeneratedImage({ url, prompt }: { url: string; prompt: string }) {
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [shareNote, setShareNote] = useState<string | null>(null)
  const download = async () => {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error('fetch failed')
      const blob = await res.blob()
      const ext = blob.type.includes('png') ? 'png' : blob.type.includes('webp') ? 'webp' : 'jpg'
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `kronizen-image.${ext}`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 4000)
    } catch {
      window.open(url, '_blank', 'noreferrer')
    }
  }
  const share = async () => {
    try {
      const res = await fetch(url)
      const blob = await res.blob()
      const file = new File([blob], 'kronizen-image.jpg', { type: blob.type || 'image/jpeg' })
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Kronizen AI image', text: prompt })
        return
      }
      throw new Error('file share unavailable')
    } catch {
      try {
        await navigator.clipboard.writeText(url.startsWith('data:') ? prompt : url)
        setShareNote(url.startsWith('data:') ? 'Prompt copied — use Download to save the image.' : 'Image link copied.')
      } catch {
        setShareNote('Sharing is not available in this browser — use Download.')
      }
    }
  }
  if (failed) {
    return (
      <div className="ai-generated-image">
        <p className="ai-note">The image didn&apos;t load — the image service may be busy.</p>
        <div className="ai-inline-actions">
          <button type="button" onClick={() => { setFailed(false); setRetry((r) => r + 1) }} className="ai-text-button">
            Retry
          </button>
          <a href={url} target="_blank" rel="noreferrer" className="ai-text-button">
            <Download className="w-4 h-4" aria-hidden /> Open full size
          </a>
        </div>
        <p className="ai-note ai-clamp-2">{prompt}</p>
      </div>
    )
  }
  return (
    <div className="ai-generated-image">
      <a href={url} target="_blank" rel="noreferrer" aria-label={`Open generated image full size: ${prompt}`}>
        <img
          key={retry}
          src={retry ? `${url}${url.includes('?') ? '&' : '?'}retry=${retry}` : url}
          alt={prompt}
          loading="lazy"
          onError={() => setFailed(true)}
          className="ai-generated-img"
        />
      </a>
      <p className="ai-note ai-clamp-2">{prompt}</p>
      <div className="ai-inline-actions">
        <button type="button" onClick={() => void download()} className="ai-text-button" aria-label="Download image">
          <Download className="w-4 h-4" aria-hidden /> Download
        </button>
        <button type="button" onClick={() => void share()} className="ai-text-button" aria-label="Share image">
          <Share2 className="w-4 h-4" aria-hidden /> Share
        </button>
        <a href={url} target="_blank" rel="noreferrer" className="ai-text-button">
          Open full size
        </a>
      </div>
      {shareNote && <p className="ai-note" role="status">{shareNote}</p>}
    </div>
  )
}

export default function KBAIPage() {
  const user = useAuthStore(s => s.user)
  const nav = useNavigate()
  const [messages, setMessages] = useState<Message[]>(() => loadHistory(user?.id))
  const [input, setInput] = useState('')
  const [mode, setMode] = useState<AiMode>('chat')
  const [loading, setLoading] = useState(false)
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [aiStatus, setAiStatus] = useState<{ live: boolean; provider?: string; model?: string } | null>(null)
  const [imageModel, setImageModel] = useState<ImageModelId>('flux')
  const [imgLoading, setImgLoading] = useState(false)
  const [anaLoading, setAnaLoading] = useState(false)
  const [searchLoading, setSearchLoading] = useState(false)
  const [attachFile, setAttachFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [lastPrompt, setLastPrompt] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [conversations, setConversations] = useState<AiConversationSummary[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyQuery, setHistoryQuery] = useState('')
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [imageAspect, setImageAspect] = useState<'square' | 'portrait' | 'wide'>('square')
  const [speakingIdx, setSpeakingIdx] = useState<number | null>(null)
  const [listening, setListening] = useState(false)
  const [voiceLang, setVoiceLang] = useState<VoiceLang>(() => readVoiceLang())
  const voiceRef = useRef<VoiceSession | null>(null)
  const voiceBaseRef = useRef('')
  const [editingIdx, setEditingIdx] = useState<number | null>(null)
  const [editText, setEditText] = useState('')
  const [expanded, setExpanded] = useState<Set<number>>(new Set())
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameText, setRenameText] = useState('')
  const [historyNote, setHistoryNote] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearError, setClearError] = useState<string | null>(null)
  // Phase 11.1: history trash never deletes directly. Backend delete is
  // a hard cascade with no restore, so confirmation comes first.
  const [pendingDelete, setPendingDelete] = useState<AiConversationSummary | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const attachRef = useRef<HTMLInputElement | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const searchAbortRef = useRef<AbortController | null>(null)
  const historyButtonRef = useRef<HTMLButtonElement | null>(null)
  const clearButtonRef = useRef<HTMLButtonElement | null>(null)
  const historyDialogRef = useRef<HTMLDivElement | null>(null)
  const clearDialogRef = useRef<HTMLDivElement | null>(null)
  const deleteDialogRef = useRef<HTMLDivElement | null>(null)
  const deleteCancelRef = useRef<HTMLButtonElement | null>(null)
  const clearCancelRef = useRef<HTMLButtonElement | null>(null)
  const deleteOpenerRef = useRef<HTMLButtonElement | null>(null)
  const historyCloseRef = useRef<HTMLButtonElement | null>(null)
  // Shared assistant thread: the same server-side agent conversation the
  // in-chat assistant panel uses, stored per user (Phase 11).
  const [agentConvId, setAgentConvId] = useState<number | null>(() =>
    readAgentConvId(localStorage, user?.id),
  )
  const scrollRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(false) // Phase 42.1: open at top, follow only after sending
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const busy = loading || imgLoading || anaLoading || searchLoading
  const limit = AI_LIMITS[mode]
  const status = aiStatusLabel(aiStatus)

  useFocusTrap(historyDialogRef, showHistory)
  // Destructive confirmations start on Cancel, never on Delete.
  useFocusTrap(clearDialogRef, confirmClear, clearCancelRef)
  useFocusTrap(deleteDialogRef, !!pendingDelete, deleteCancelRef)

  // Follow new messages only while the reader is already near the
  // bottom; never yank them away from earlier replies mid-stream.
  useEffect(() => {
    const el = scrollRef.current
    if (el && nearBottomRef.current) el.scrollTo(0, el.scrollHeight)
  }, [messages, loading])
  /* Phase 42.1: land at the top on open even with restored history. */
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = 0
    const t = setTimeout(() => { if (scrollRef.current && !nearBottomRef.current) scrollRef.current.scrollTop = 0 }, 120)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onScrollMessages = () => {
    const el = scrollRef.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120
    nearBottomRef.current = near
    setShowScrollBottom(!near && messages.length > 0)
  }

  const scrollToBottom = () => {
    const el = scrollRef.current
    if (!el) return
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    el.scrollTo({ top: el.scrollHeight, behavior: reduce ? 'auto' : 'smooth' })
    nearBottomRef.current = true
    setShowScrollBottom(false)
  }
  useEffect(() => () => {
    abortRef.current?.abort()
    searchAbortRef.current?.abort()
    voiceRef.current?.stop()
    stopSpeak()
  }, [])

  // Memory: persist the conversation per user so refreshes keep context.
  useEffect(() => {
    if (user?.id == null) return
    try {
      localStorage.setItem(`kb_ai_history_${user.id}`, JSON.stringify(messages.slice(-HISTORY_CAP)))
    } catch {}
  }, [messages, user?.id])

  // Auto-grow the composer up to a cap.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`
  }, [input])

  const persistAgentConv = (id: number | null | undefined) => {
    if (id == null) return
    setAgentConvId(id)
    const key = agentConvKey(user?.id)
    if (key) {
      try { localStorage.setItem(key, String(id)) } catch {}
    }
  }

  const forgetAgentConv = () => {
    setAgentConvId(null)
    const key = agentConvKey(user?.id)
    try {
      if (key) localStorage.removeItem(key)
      localStorage.removeItem('kb_agent_conv_id')
    } catch {}
  }

  // Shared thread restore: server history wins when a shared conversation
  // exists; otherwise the legacy local history stands (first run).
  useEffect(() => {
    if (agentConvId == null) return
    let cancelled = false
    agentApi.history(agentConvId).then((res: any) => {
      if (cancelled || !res?.success) return
      const rows = normalizeAiMessages(res.data?.messages)
      if (rows.length === 0) return
      setMessages(rows)
    }).catch(() => {
      // Conversation was deleted elsewhere — drop the stale key.
      if (!cancelled) forgetAgentConv()
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentConvId])

  useEffect(() => {
    aiApi.status()
      .then((r: any) => {
        if (r?.success) setAiStatus({ live: !!r.data?.live, provider: r.data?.provider, model: r.data?.model })
      })
      .catch(() => {})
  }, [])

  // Escape closes only the topmost layer and returns focus to its opener.
  useEffect(() => {
    if (!showHistory && !confirmClear && !pendingDelete) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      if (pendingDelete) {
        // Escape closes only the confirmation; history stays open and
        // focus returns to the exact trash button that opened it.
        if (!deleting) {
          setPendingDelete(null)
          setDeleteError(null)
          deleteOpenerRef.current?.focus({ preventScroll: true })
        }
      } else if (confirmClear) {
        setConfirmClear(false)
        clearButtonRef.current?.focus({ preventScroll: true })
      } else {
        setShowHistory(false)
        historyButtonRef.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [showHistory, confirmClear, pendingDelete, deleting])

  const stop = () => {
    abortRef.current?.abort()
    searchAbortRef.current?.abort()
  }

  const openHistory = async () => {
    setHistoryQuery('')
    setShowHistory(true)
    setHistoryLoading(true)
    setHistoryError(null)
    try {
      const res: any = await agentApi.conversations()
      setConversations(normalizeAiConversations(res?.data ?? res))
    } catch (e: any) {
      setHistoryError(aiErrorMessage(e, 'Could not load your AI chats.'))
    }
    setHistoryLoading(false)
  }

  const openConversation = async (id: number) => {
    setShowHistory(false)
    historyButtonRef.current?.focus({ preventScroll: true })
    try {
      const res: any = await agentApi.history(id)
      const rows = normalizeAiMessages(res?.data?.messages)
      setMessages(rows)
      persistAgentConv(id)
      setError(null)
    } catch (e: any) {
      setError(aiErrorMessage(e, 'Could not open that chat.'))
    }
  }

  const requestDeleteConversation = (
    conversation: AiConversationSummary,
    opener: HTMLButtonElement,
  ) => {
    deleteOpenerRef.current = opener
    setDeleteError(null)
    setPendingDelete(conversation)
  }

  const cancelDeleteConversation = () => {
    if (deleting) return
    setPendingDelete(null)
    setDeleteError(null)
    deleteOpenerRef.current?.focus({ preventScroll: true })
  }

  const confirmDeleteConversation = async () => {
    if (!pendingDelete || deleting) return
    const { id } = pendingDelete
    setDeleting(true)
    setDeleteError(null)
    try {
      await agentApi.removeConversation(id)
      setConversations(prev => prev.filter(c => c.id !== id))
      if (id === agentConvId) {
        forgetAgentConv()
        setMessages([])
      }
      setPendingDelete(null)
      // The trash row is gone; land on the history close button.
      historyCloseRef.current?.focus({ preventScroll: true })
    } catch (e: any) {
      setDeleteError(aiErrorMessage(e, 'Could not delete that chat.'))
    }
    setDeleting(false)
  }

  const newChat = () => {
    if (busy) return
    forgetAgentConv()
    setMessages([])
    setError(null)
    setLastPrompt(null)
    setShowHistory(false)
    inputRef.current?.focus()
  }

  const clearChat = async () => {
    if (clearing) return
    setClearing(true)
    setClearError(null)
    try {
      // Real delete: the server thread is removed, not just forgotten.
      if (agentConvId != null) await agentApi.removeConversation(agentConvId)
    } catch (e: any) {
      // 404 means the thread is already gone server-side, so clearing
      // locally is honest. Any other failure keeps the messages and
      // the dialog open so the user can retry — nothing is wiped.
      if (e?.response?.status !== 404) {
        setClearError('Could not delete that chat. Your messages are still here — try again.')
        setClearing(false)
        return
      }
    }
    setMessages([])
    setAttachFile(null)
    setError(null)
    setLastPrompt(null)
    forgetAgentConv()
    if (user?.id != null) {
      try { localStorage.removeItem(`kb_ai_history_${user.id}`) } catch {}
    }
    setClearing(false)
    setConfirmClear(false)
    inputRef.current?.focus()
  }

  const sendImage = async (promptText?: string) => {
    nearBottomRef.current = true
    const prompt = (promptText ?? input).trim()
    if (!prompt || imgLoading || loading) return
    setError(null)
    setLastPrompt(prompt)
    setMessages(prev => [...prev, { role: 'user', content: prompt, timestamp: new Date() }])
    setInput('')
    setImgLoading(true)
    const slot = { i: -1 }
    setMessages(prev => {
      const next = [...prev, { role: 'assistant' as const, content: prompt, timestamp: new Date(), imageUrl: 'pending' }]
      slot.i = next.length - 1
      return next
    })
    try {
      const size = imageAspect === 'portrait' ? { width: 768, height: 1024 }
        : imageAspect === 'wide' ? { width: 1024, height: 768 }
        : { width: 1024, height: 1024 }
      const r: any = await aiApi.generateImage(prompt, imageModel, size)
      const url = r?.data?.image_url ?? r?.image_url
      if (!url) throw new Error('no image url')
      const note = r?.data?.fallback
        ? (r?.data?.error ? `Fallback model used — ${r.data.error}` : 'Fallback model used — the selected model was unavailable.')
        : undefined
      setMessages(prev => {
        const next = [...prev]
        if (next[slot.i] && next[slot.i].role === 'assistant') {
          next[slot.i] = { ...next[slot.i], imageUrl: url, ...(note ? { note } : {}) }
        }
        return next
      })
    } catch (e: any) {
      setMessages(prev => prev.filter((_, i) => i !== slot.i))
      setError(aiErrorMessage(e, 'Could not generate that image — the image service may be busy. Try again in a moment.'))
    }
    setImgLoading(false)
    inputRef.current?.focus()
  }

  const send = async (
    promptText?: string,
    opts?: { appendUser?: boolean; chatMode?: 'normal' | 'regenerate' | 'edit'; replaceLastAssistant?: boolean },
  ) => {
    nearBottomRef.current = true
    const text = (promptText ?? input).trim()
    if (!text || loading) return
    setError(null)
    setLastPrompt(text)
    stopSpeak()
    setSpeakingIdx(null)
    const chatMode = opts?.chatMode ?? 'normal'
    // Placeholder assistant slot fills token-by-token (Phase 20 real
    // streaming); regenerate/edit reuse the last answer's slot.
    const base = messages.length
    const slotIdx = opts?.replaceLastAssistant
      ? base - 1
      : base + (opts?.appendUser === false ? 0 : 1)
    setMessages(prev => {
      const next = [...prev]
      if (opts?.appendUser !== false && !opts?.replaceLastAssistant) {
        next.push({ role: 'user', content: text, timestamp: new Date() })
      }
      if (opts?.replaceLastAssistant && next[slotIdx]?.role === 'assistant') {
        next[slotIdx] = { role: 'assistant', content: '', timestamp: new Date() }
      } else if (!opts?.replaceLastAssistant) {
        next.push({ role: 'assistant', content: '', timestamp: new Date() })
      }
      return next
    })
    setInput('')
    abortRef.current = new AbortController()
    const signal = abortRef.current.signal
    setLoading(true)
    let streamed = ''
    let partialError = false
    const fillSlot = (content: string, note?: string) => {
      setMessages(prev => {
        const next = [...prev]
        if (next[slotIdx] && next[slotIdx].role === 'assistant') {
          next[slotIdx] = { ...next[slotIdx], content, ...(note ? { note } : {}) }
          return next
        }
        return prev
      })
    }
    const dropSlot = () => setMessages(prev => prev.filter((_, i) => i !== slotIdx))
    try {
      const full = await agentApi.chatStream(text, agentConvId, {
        mode: chatMode,
        onConversation: (id, provider) => {
          persistAgentConv(id)
          if (provider) {
            setAiStatus(s => ({ live: provider.toLowerCase() !== 'mock' && provider.toLowerCase() !== 'help-guide', provider, model: s?.model }))
          }
        },
        onToken: (delta) => {
          streamed += delta
          fillSlot(streamed)
        },
        onError: () => { partialError = true },
        onFinal: (reply) => fillSlot(reply, partialError ? 'Reply was cut short — this is the partial answer.' : undefined),
      }, signal)
      if (!full.trim()) {
        dropSlot()
        setError('Kronizen AI returned an empty reply. Please try again.')
      }
    } catch (streamError: any) {
      if (signal.aborted) {
        // Stop keeps whatever already streamed, labelled honestly.
        if (streamed.trim()) fillSlot(streamed, 'Stopped — partial answer.')
        else dropSlot()
      } else if (streamed.trim()) {
        fillSlot(streamed, 'Reply was cut short — this is the partial answer.')
      } else {
        // Stream failed before any token: fall back to the plain turn.
        try {
          const res: any = await agentApi.chat(text, agentConvId, chatMode)
          persistAgentConv(res.data?.conversation_id)
          if (res.data?.provider) {
            setAiStatus(s => ({ live: String(res.data.provider).toLowerCase() !== 'mock', provider: res.data.provider, model: s?.model }))
          }
          if (typeof res.data?.response === 'string' && res.data.response.trim()) {
            fillSlot(res.data.response)
          } else {
            dropSlot()
            setError('Kronizen AI returned an empty reply. Please try again.')
          }
        } catch (e: any) {
          dropSlot()
          setError(aiErrorMessage(e ?? streamError))
        }
      }
    }
    abortRef.current = null
    setLoading(false)
    inputRef.current?.focus()
  }

  const lastUserText = [...messages].reverse().find(m => m.role === 'user')?.content ?? null

  const regenerate = () => {
    if (busy || !lastUserText) return
    if (agentConvId == null) {
      // No server thread yet (local-only history): plain resend.
      void send(lastUserText, { appendUser: false })
      return
    }
    void send(lastUserText, { appendUser: false, chatMode: 'regenerate', replaceLastAssistant: true })
  }

  const submitEdit = (idx: number) => {
    const text = editText.trim()
    if (!text || busy) return
    setEditingIdx(null)
    setMessages(prev => prev.map((m, i) => (i === idx ? { ...m, content: text } : m)))
    if (agentConvId == null) {
      void send(text, { appendUser: false, replaceLastAssistant: true })
    } else {
      void send(text, { appendUser: false, chatMode: 'edit', replaceLastAssistant: true })
    }
  }

  const toggleSpeak = (content: string, idx: number) => {
    if (speakingIdx === idx) {
      stopSpeak()
      setSpeakingIdx(null)
      return
    }
    if (speakText(content, () => setSpeakingIdx(null))) setSpeakingIdx(idx)
    else setError('Read-aloud is not supported in this browser.')
  }

  const shareText = async (text: string, title = 'Kronizen AI') => {
    try {
      if (navigator.share) {
        await navigator.share({ title, text })
        return
      }
      throw new Error('no share')
    } catch (e: any) {
      if (e?.name === 'AbortError') return
      try {
        await navigator.clipboard.writeText(text)
        setError(null)
        setHistoryNote('Copied — paste it anywhere to share.')
      } catch {
        setError('Sharing is not available in this browser.')
      }
    }
  }

  const exportChat = () => {
    const md = aiChatToMarkdown(currentChatTitle, messages)
    const blob = new Blob([md], { type: 'text/markdown' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'kronizen-ai-chat.md'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 4000)
  }

  const toggleVoice = () => {
    if (listening) {
      voiceRef.current?.stop()
      return
    }
    voiceBaseRef.current = input ? `${input.trim()} ` : ''
    const session = startVoiceInput({
      lang: voiceLang,
      onText: (text) => setInput((voiceBaseRef.current + text).slice(0, limit)),
      onError: (message) => setError(message),
      onEnd: () => {
        setListening(false)
        voiceRef.current = null
        inputRef.current?.focus()
      },
    })
    if (session) {
      voiceRef.current = session
      setListening(true)
      setError(null)
    }
  }

  const togglePin = async (c: AiConversationSummary) => {
    const next = !c.pinned
    setConversations(prev => sortAiConversations(prev.map(x => (x.id === c.id ? { ...x, pinned: next } : x))))
    try {
      await agentApi.patchConversation(c.id, { pinned: next })
    } catch (e: any) {
      setConversations(prev => sortAiConversations(prev.map(x => (x.id === c.id ? { ...x, pinned: c.pinned } : x))))
      setHistoryNote(aiErrorMessage(e, 'Could not update the pin.'))
    }
  }

  const submitRename = async (c: AiConversationSummary) => {
    const title = renameText.trim()
    setRenamingId(null)
    if (!title || title === c.title) return
    setConversations(prev => prev.map(x => (x.id === c.id ? { ...x, title } : x)))
    try {
      await agentApi.patchConversation(c.id, { title })
    } catch (e: any) {
      setConversations(prev => prev.map(x => (x.id === c.id ? { ...x, title: c.title } : x)))
      setHistoryNote(aiErrorMessage(e, 'Could not rename that chat.'))
    }
  }

  const sendSearch = async (queryText?: string) => {
    nearBottomRef.current = true
    const query = (queryText ?? input).trim()
    if (!query || searchLoading || loading) return
    setError(null)
    setLastPrompt(query)
    searchAbortRef.current?.abort()
    const ctrl = new AbortController()
    searchAbortRef.current = ctrl
    setMessages(prev => [...prev, { role: 'user', content: query, timestamp: new Date() }])
    setInput('')
    setSearchLoading(true)
    try {
      // smartSearch is membership-scoped server-side: only chats you belong to.
      const r: any = await aiApi.smartSearch(query, ctrl.signal)
      if (ctrl.signal.aborted) return
      const summary = String(r?.data?.summary ?? r?.summary ?? '').trim()
      const hits: SmartHit[] = Array.isArray(r?.data?.results ?? r?.results)
        ? (r.data?.results ?? r.results).filter((h: any) => h && typeof h.conversation_id === 'number')
        : []
      const summaryKind = String(r?.data?.summary_kind ?? r?.summary_kind ?? '')
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: summary || (hits.length ? `Found ${hits.length} match${hits.length === 1 ? '' : 'es'}.` : 'No matching messages found.'),
        timestamp: new Date(),
        hits,
        ...(hits.length
          ? { note: summaryKind === 'ai' ? 'AI summary of the matching messages below — open a source to verify.' : 'Keyword matches from chats you belong to.' }
          : {}),
      }])
    } catch (e: any) {
      if (ctrl.signal.aborted || e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError') return
      setError(`Search failed — ${aiErrorMessage(e, 'try again in a moment.')}`)
    }
    if (searchAbortRef.current === ctrl) searchAbortRef.current = null
    setSearchLoading(false)
    inputRef.current?.focus()
  }

  const submit = () => {
    if (attachFile) void sendFile()
    else if (mode === 'search') void sendSearch()
    else if (mode === 'image') void sendImage()
    else void send()
  }

  const retryLast = () => {
    if (!lastPrompt || busy) return
    setError(null)
    if (mode === 'search') void sendSearch(lastPrompt)
    else if (mode === 'image') void sendImage(lastPrompt)
    else if (agentConvId != null && messages[messages.length - 1]?.role === 'assistant') regenerate()
    else void send(lastPrompt, { appendUser: false })
  }

  const copyMessage = async (content: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(content)
      setCopiedIdx(idx)
      setTimeout(() => setCopiedIdx(null), 2000)
    } catch {
      setError('Copy is not available in this browser.')
    }
  }

  const sendFile = async () => {
    nearBottomRef.current = true
    const file = attachFile
    if (!file || anaLoading || loading) return
    const audio = isAudioFile(file)
    const question = input.trim()
    setError(null)
    setMessages(prev => [...prev, {
      role: 'user',
      content: question || (audio ? `Transcribe ${file.name}` : `Analyze ${file.name}`),
      timestamp: new Date(),
      fileName: file.name,
    }])
    setInput('')
    setAttachFile(null)
    setAnaLoading(true)
    const slot = { i: -1 }
    setMessages(prev => {
      const next = [...prev, { role: 'assistant' as const, content: '', timestamp: new Date(), fileName: file.name }]
      slot.i = next.length - 1
      return next
    })
    try {
      // Audio files go to the transcription endpoint, everything else to analysis.
      const r: any = audio
        ? await aiApi.transcribe(file)
        : await aiApi.analyzeFile(file, question || undefined)
      const analysis = String(r?.data?.transcription ?? r?.transcription ?? r?.data?.analysis ?? r?.analysis ?? '').trim()
      if (!analysis) throw new Error(audio ? 'empty transcription' : 'empty analysis')
      setMessages(prev => {
        const next = [...prev]
        if (next[slot.i] && next[slot.i].role === 'assistant') {
          next[slot.i] = { ...next[slot.i], content: analysis }
        }
        return next
      })
    } catch (e: any) {
      setMessages(prev => prev.filter((_, i) => i !== slot.i))
      setError(aiErrorMessage(e, audio ? 'Could not transcribe that audio — try again in a moment.' : 'Could not analyze that file — try again in a moment.'))
    }
    setAnaLoading(false)
    inputRef.current?.focus()
  }

  const lastAssistantIdx = messages.map((m, i) => (m.role === 'assistant' ? i : -1)).filter(i => i >= 0).pop() ?? -1
  const canSubmit = !busy && (!!attachFile || !!input.trim())
  const currentConversation = conversations.find(c => c.id === agentConvId)
  const currentChatTitle = currentConversation?.title
    || messages.find(m => m.role === 'user')?.content.trim().slice(0, 80)
    || 'this AI chat'
  const currentMessageCount = currentConversation?.messageCount ?? messages.length
  const visibleConversations = filterAiConversations(conversations, historyQuery)

  return (
    <div className="ai-page">
      <header className="ai-header">
        <div className="ai-column ai-header-inner">
          <button
            type="button"
            onClick={() => nav('/chat')}
            aria-label="Back to chats"
            className="ai-icon-button ai-header-back"
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </button>
          <div className="ai-header-text">
            <h1 className="ai-title">Kronizen AI</h1>
          </div>
          <span
            className={`ai-status-pill ${aiStatus?.live ? 'is-live' : ''}`}
            role="status"
            title={status.detail}
            aria-label={`${status.pill}. ${status.detail}`}
          >
            {loading ? 'Thinking…' : imgLoading ? 'Creating image…' : anaLoading ? 'Reading file…' : searchLoading ? 'Searching…' : status.pill}
          </span>
          <button
            ref={historyButtonRef}
            type="button"
            onClick={() => void openHistory()}
            aria-label="AI chat history"
            className="ai-icon-button ai-header-history"
          >
            <History className="w-5 h-5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={newChat}
            disabled={busy || messages.length === 0}
            aria-label="New AI chat"
            className="ai-icon-button ai-header-new"
          >
            <Plus className="w-5 h-5" aria-hidden />
          </button>
          {messages.length > 0 && (
            <button
              ref={clearButtonRef}
              type="button"
              onClick={() => { setClearError(null); setConfirmClear(true) }}
              disabled={busy}
              aria-label="Clear chat"
              title="Clear chat"
              className="ai-icon-button ai-header-clear"
            >
              <Trash2 className="w-5 h-5" aria-hidden />
            </button>
          )}
        </div>
      </header>

      <div className="ai-scroll-wrap">
      <div ref={scrollRef} className="ai-scroll" onScroll={onScrollMessages}>
        <div className="ai-column ai-messages" role="log" aria-label="Kronizen AI conversation">
          {messages.length === 0 && (
            <div className="ai-empty">
              <AiFace size={48} state="idle" />
              <p className="ai-empty-greeting">Hi {user?.display_name || 'there'}</p>
              <h2 className="ai-empty-title">How can I help?</h2>
              <p className="ai-empty-note">
                Ask about Kronizen, search your chats, analyze a file, or create an image.
              </p>
              <AiSuggestions disabled={busy} onSelect={q => { setMode('chat'); void send(q) }} />
              <div className="ai-prompt-library">
                {AI_PROMPT_LIBRARY.map(cat => (
                  <div key={cat.label} className="ai-prompt-cat">
                    <p className="ai-prompt-cat-label">{cat.label}</p>
                    <div className="ai-chip-row">
                      {cat.prompts.map(pr => (
                        <button
                          key={pr.text}
                          type="button"
                          className="ai-chip"
                          disabled={busy}
                          onClick={() => { setMode(pr.mode); if (pr.mode === 'chat') void send(pr.text); else setInput(pr.text) }}
                        >
                          {pr.text}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <p className="ai-empty-privacy" aria-live="polite">
                {status.detail} AI can make mistakes — check important answers. Don&apos;t share passwords or secret keys.
              </p>
            </div>
          )}

          {messages.map((m, i) => (
            <article key={i} className={`ai-message is-${m.role}`}>
              <p className="ai-message-role">{m.role === 'user' ? 'You' : 'Kronizen AI'}</p>
              <div className="ai-message-body">
                {m.imageUrl ? (
                  m.imageUrl === 'pending' ? (
                    <div className="ai-image-pending" role="status" aria-label="Creating image">
                      <AiFace size={32} state="working" />
                      <span>Creating image…</span>
                    </div>
                  ) : (
                    <>
                      <GeneratedImage url={m.imageUrl} prompt={m.content} />
                      {m.note && <p className="ai-note ai-note-warn">{m.note}</p>}
                    </>
                  )
                ) : m.role === 'user' ? (
                  editingIdx === i ? (
                    <div className="ai-edit-box">
                      <textarea
                        value={editText}
                        onChange={e => setEditText(e.target.value)}
                        rows={3}
                        maxLength={AI_LIMITS.chat}
                        aria-label="Edit your message"
                        autoFocus
                      />
                      <div className="ai-inline-actions">
                        <button type="button" className="ai-action-button" onClick={() => submitEdit(i)} disabled={!editText.trim() || busy}>
                          <Check className="w-4 h-4" aria-hidden /> Save &amp; resend
                        </button>
                        <button type="button" className="ai-action-button" onClick={() => setEditingIdx(null)}>
                          <X className="w-4 h-4" aria-hidden /> Cancel
                        </button>
                      </div>
                      <p className="ai-note">Editing replaces this message and its answer.</p>
                    </div>
                  ) : (
                  <>
                    {m.fileName && (
                      <span className="ai-file-chip">
                        <Paperclip className="w-4 h-4" aria-hidden />
                        <span className="ai-file-name">{m.fileName}</span>
                      </span>
                    )}
                    <span className="ai-user-text">{m.content}</span>
                  </>
                  )
                ) : m.content ? (
                  <>
                    <div className={!expanded.has(i) && m.content.length > 1800 && !(loading && i === messages.length - 1) ? 'ai-long-collapsed' : undefined}>
                      <Suspense fallback={<span className="ai-user-text">{m.content}</span>}>
                        <AiMarkdown text={m.content} />
                      </Suspense>
                    </div>
                    {m.note && <p className="ai-note ai-note-warn" role="status">{m.note}</p>}
                    {m.content.length > 1800 && !(loading && i === messages.length - 1) && (
                      <button
                        type="button"
                        className="ai-action-button"
                        aria-expanded={expanded.has(i)}
                        onClick={() => setExpanded(prev => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n })}
                      >
                        {expanded.has(i) ? 'Show less' : 'Show full answer'}
                      </button>
                    )}
                  </>
                ) : (
                  <span className="ai-note" role="status">Working…</span>
                )}

                {m.role === 'assistant' && m.hits && m.hits.length > 0 && (
                  <div className="ai-hits" aria-label="Sources from your chats">
                    <p className="ai-prompt-cat-label">Sources from your chats</p>
                    {m.hits.map(h => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => nav(`/chat?conv=${h.conversation_id}`)}
                        aria-label={`Open chat ${h.conversation} with message from ${h.sender}`}
                        className="ai-hit"
                      >
                        <MessageCircle className="w-4 h-4" aria-hidden />
                        <span className="ai-hit-text">
                          <span className="ai-hit-title">{h.sender} <span className="ai-hit-in">in {h.conversation}{h.created_at ? ` · ${new Date(h.created_at).toLocaleDateString()}` : ''}</span></span>
                          <span className="ai-hit-body">{h.content}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {m.role === 'user' && i === messages.length - 2 && messages[messages.length - 1]?.role === 'assistant' && !busy && editingIdx !== i && (
                <div className="ai-message-actions ai-msg-actions-user">
                  <button type="button" onClick={() => { setEditingIdx(i); setEditText(m.content) }} aria-label="Edit message" className="ai-action-button">
                    <Pencil className="w-4 h-4" aria-hidden /> Edit
                  </button>
                </div>
              )}
              {m.role === 'assistant' && m.content && !m.imageUrl && (
                <div className="ai-message-actions">
                  <button
                    type="button"
                    onClick={() => void copyMessage(m.content, i)}
                    aria-label={copiedIdx === i ? 'Copied' : 'Copy reply'}
                    className="ai-action-button"
                  >
                    {copiedIdx === i ? <Check className="w-4 h-4" aria-hidden /> : <Copy className="w-4 h-4" aria-hidden />}
                    {copiedIdx === i ? 'Copied' : 'Copy'}
                  </button>
                  <button type="button" onClick={() => void shareText(m.content)} aria-label="Share reply" className="ai-action-button">
                    <Share2 className="w-4 h-4" aria-hidden /> Share
                  </button>
                  {speechSupported() && (
                    <button type="button" onClick={() => toggleSpeak(m.content, i)} aria-label={speakingIdx === i ? 'Stop reading aloud' : 'Listen to reply'} aria-pressed={speakingIdx === i} className="ai-action-button">
                      {speakingIdx === i ? <Square className="w-4 h-4" aria-hidden /> : <Volume2 className="w-4 h-4" aria-hidden />}
                      {speakingIdx === i ? 'Stop' : 'Listen'}
                    </button>
                  )}
                  {i === lastAssistantIdx && lastPrompt && mode === 'chat' && (
                    <button
                      type="button"
                      onClick={regenerate}
                      disabled={busy}
                      aria-label="Regenerate answer"
                      className="ai-action-button"
                    >
                      <RotateCcw className="w-4 h-4" aria-hidden />
                      Regenerate
                    </button>
                  )}
                </div>
              )}
              {m.role === 'assistant' && i === lastAssistantIdx && mode === 'chat' && !busy && m.content && !m.imageUrl && (
                <div className="ai-chip-row ai-followups" aria-label="Follow-up ideas">
                  {aiFollowUps(m.content).map(f => (
                    <button key={f} type="button" className="ai-chip" onClick={() => void send(f)}>{f}</button>
                  ))}
                </div>
              )}
            </article>
          ))}

          {loading && (
            <div className="ai-thinking" role="status" aria-label="Kronizen AI is thinking">
              <AiFace size={24} state="thinking" />
              <span>Thinking…</span>
            </div>
          )}

          {error && (
            <div className="ai-error" role="alert">
              <p>{error}</p>
              {lastPrompt && (
                <button type="button" onClick={retryLast} disabled={busy} className="ai-action-button">
                  <RotateCcw className="w-4 h-4" aria-hidden />
                  Try again
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {showScrollBottom && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="Scroll to latest message"
          className="ai-scroll-bottom"
        >
          <ChevronDown className="w-5 h-5" aria-hidden />
        </button>
      )}
      </div>

      <div className="ai-composer-wrap">
        <div className="ai-column">
          <div className="ai-mode-row" role="group" aria-label="AI mode">
            <button
              type="button"
              aria-pressed={mode === 'chat'}
              disabled={busy}
              onClick={() => setMode('chat')}
              className={`ai-mode-button ${mode === 'chat' ? 'is-active' : ''}`}
            >
              <MessageCircle className="w-4 h-4" aria-hidden /> Chat
              <Check className="ai-mode-check w-3.5 h-3.5" aria-hidden />
            </button>
            <button
              type="button"
              aria-pressed={mode === 'image'}
              aria-label="Toggle image generation"
              disabled={busy}
              onClick={() => setMode(mode === 'image' ? 'chat' : 'image')}
              className={`ai-mode-button ${mode === 'image' ? 'is-active' : ''}`}
            >
              <ImageIcon className="w-4 h-4" aria-hidden /> Image
              <Check className="ai-mode-check w-3.5 h-3.5" aria-hidden />
            </button>
            <button
              type="button"
              aria-pressed={mode === 'search'}
              aria-label="Toggle chat search"
              disabled={busy}
              onClick={() => { setMode(mode === 'search' ? 'chat' : 'search'); setAttachFile(null) }}
              className={`ai-mode-button ${mode === 'search' ? 'is-active' : ''}`}
            >
              <Search className="w-4 h-4" aria-hidden /> Search
              <Check className="ai-mode-check w-3.5 h-3.5" aria-hidden />
            </button>
          </div>

          {mode === 'image' && (
            <div className="ai-model-row">
              <label htmlFor="kbai-image-model" className="ai-model-label">Image model</label>
              <select
                id="kbai-image-model"
                value={imageModel}
                onChange={(e) => setImageModel(e.target.value as ImageModelId)}
                className="ai-model-select"
                aria-label="Image model"
              >
                {(['Keyless', 'Cloudflare'] as const).map((g) => (
                  <optgroup key={g} label={g}>
                    {IMAGE_MODELS.filter((m) => m.group === g).map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          )}

          {mode === 'image' && (
            <div className="ai-aspect" role="group" aria-label="Image shape">
              {([['square', 'Square'], ['portrait', 'Portrait'], ['wide', 'Wide']] as const).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={imageAspect === v}
                  className={`ai-chip${imageAspect === v ? ' ai-chip-active' : ''}`}
                  onClick={() => setImageAspect(v)}
                >
                  {label}
                </button>
              ))}
              <span className="ai-note">Some models may ignore the requested shape.</span>
            </div>
          )}

          {attachFile && (
            <div className="ai-attach-chip">
              <Paperclip className="w-4 h-4" aria-hidden />
              <span className="ai-file-name">{attachFile.name}</span>
              <span className="ai-note">· {(attachFile.size / 1024).toFixed(0)} KB · contents are sent for analysis</span>
              <button type="button" onClick={() => setAttachFile(null)} className="ai-chip-remove" aria-label="Remove attachment">
                <X className="w-4 h-4" aria-hidden />
              </button>
            </div>
          )}

          {listening && (
            <p className="ai-note ai-listening-note" role="status">
              Listening in {voiceLangLabel(voiceLang)}… tap the mic to stop. Voice is recognised by your browser.
            </p>
          )}
          <div className="ai-composer">
            <input
              ref={attachRef}
              type="file"
              className="hidden"
              aria-label="Attach a file for analysis"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) {
                  const check = validateAiAttachment(f)
                  if (!check.ok) {
                    setError(check.reason)
                  } else {
                    setError(null)
                    setAttachFile(f)
                    setMode('chat')
                  }
                }
                e.target.value = ''
              }}
            />
            {mode === 'chat' && voiceInputSupported() && (
              <>
                <button
                  type="button"
                  onClick={toggleVoice}
                  disabled={busy && !listening}
                  className={`ai-icon-button${listening ? ' ai-voice-listening' : ''}`}
                  aria-label={listening ? 'Stop voice input' : 'Voice input'}
                  aria-pressed={listening}
                >
                  <Mic className="w-5 h-5" aria-hidden />
                </button>
                <button
                  type="button"
                  className="ai-voice-lang"
                  aria-label={`Voice language: ${voiceLangLabel(voiceLang)}. Tap to switch to ${voiceLangLabel(nextVoiceLang(voiceLang))}.`}
                  onClick={() => { const n = nextVoiceLang(voiceLang); setVoiceLang(n); saveVoiceLang(n) }}
                >
                  {voiceLangShort(voiceLang)}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => attachRef.current?.click()}
              disabled={busy}
              className={`ai-icon-button ${attachFile ? 'is-active' : ''}`}
              aria-label="Attach a file for analysis"
              title="Attach a text file, code, PDF, or audio (max 5 MB)"
            >
              <Paperclip className="w-5 h-5" aria-hidden />
            </button>
            <label htmlFor="kbai-input" className="sr-only">
              {mode === 'search' ? 'Search your chats' : mode === 'image' ? 'Describe the image' : 'Ask Kronizen AI'}
            </label>
            <textarea
              id="kbai-input"
              ref={inputRef}
              value={input}
              maxLength={limit}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  submit()
                }
              }}
              placeholder={mode === 'search' ? 'Search your chats…' : mode === 'image' ? 'Describe the image…' : attachFile ? 'Ask about this file (optional)…' : 'Ask Kronizen AI anything…'}
              rows={1}
              aria-describedby="kbai-composer-hint"
              className="ai-textarea"
            />
            {loading || searchLoading ? (
              <button type="button" onClick={stop} className="ai-send-button is-stop" aria-label="Stop generating">
                <Square className="w-4 h-4" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                onClick={submit}
                disabled={!canSubmit}
                className="ai-send-button"
                aria-label={attachFile ? 'Analyze file' : mode === 'image' ? 'Generate image' : mode === 'search' ? 'Search chats' : 'Send'}
              >
                {mode === 'search' && !attachFile ? <Search className="w-4 h-4" aria-hidden /> : mode === 'image' && !attachFile ? <ImageIcon className="w-4 h-4" aria-hidden /> : <Send className="w-4 h-4" aria-hidden />}
              </button>
            )}
          </div>
          {/* Phase 11.5: no visible hint/counter row (Krishna asked to
              remove it). The instruction stays for screen readers via
              aria-describedby; the counter appears only near the limit,
              which maxLength still enforces. */}
          <p id="kbai-composer-hint" className="sr-only">
            {mode === 'search'
              ? 'Searches only chats you belong to. '
              : mode === 'image'
                ? 'Image prompts are sent to the image service. '
                : ''}
            Enter to send · Shift+Enter for a new line. Limit {limit} characters.
          </p>
          {input.length >= limit * 0.9 && (
            <p className="ai-composer-hint ai-composer-near-limit" role="status">
              <span>{limit - input.length} characters left</span>
              <span className="ai-composer-count is-near-limit">{input.length}/{limit}</span>
            </p>
          )}
        </div>
      </div>

      {showHistory && (
        <div className="ai-dialog-scrim" onClick={() => { setShowHistory(false); historyButtonRef.current?.focus({ preventScroll: true }) }}>
          <div
            ref={historyDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="AI chat history"
            tabIndex={-1}
            className="ai-dialog"
            onClick={e => e.stopPropagation()}
          >
            <div className="ai-dialog-header">
              <div>
                <h2 className="ai-dialog-title">AI chats</h2>
                {!historyLoading && !historyError && (
                  <p className="ai-note">
                    {conversations.length} saved chat{conversations.length === 1 ? '' : 's'} total
                  </p>
                )}
                <p className="ai-note">{status.detail}</p>
              </div>
              <button
                ref={historyCloseRef}
                type="button"
                onClick={() => { setShowHistory(false); historyButtonRef.current?.focus({ preventScroll: true }) }}
                aria-label="Close AI chat history"
                className="ai-icon-button"
              >
                <X className="w-5 h-5" aria-hidden />
              </button>
            </div>
            <button type="button" onClick={newChat} disabled={busy} className="ai-new-chat-button">
              <Plus className="w-4 h-4" aria-hidden /> New chat
            </button>
            {messages.length > 0 && (
              <div className="ai-inline-actions">
                <button type="button" className="ai-action-button" onClick={exportChat} aria-label="Export current chat">
                  <Download className="w-4 h-4" aria-hidden /> Export current chat (.md)
                </button>
                <button type="button" className="ai-action-button" onClick={() => void shareText(aiChatToMarkdown(currentChatTitle, messages), currentChatTitle)} aria-label="Share current chat">
                  <Share2 className="w-4 h-4" aria-hidden /> Share current chat
                </button>
              </div>
            )}
            {historyNote && <p className="ai-note" role="status">{historyNote}</p>}
            {!historyLoading && !historyError && conversations.length > 0 && (
              <div className="ai-history-search">
                <Search className="w-4 h-4" aria-hidden />
                <label htmlFor="kbai-history-search" className="sr-only">Search saved AI chats</label>
                <input
                  id="kbai-history-search"
                  type="search"
                  value={historyQuery}
                  onChange={e => setHistoryQuery(e.target.value)}
                  placeholder="Search saved chats"
                  className="ai-history-search-input"
                />
                {historyQuery && (
                  <button
                    type="button"
                    onClick={() => setHistoryQuery('')}
                    aria-label="Clear history search"
                    className="ai-chip-remove"
                  >
                    <X className="w-4 h-4" aria-hidden />
                  </button>
                )}
              </div>
            )}
            {!historyLoading && !historyError && historyQuery.trim() && (
              <p className="ai-note" role="status">
                {visibleConversations.length} matching chat{visibleConversations.length === 1 ? '' : 's'}
              </p>
            )}
            {historyLoading ? (
              <p className="ai-note" role="status">Loading your AI chats…</p>
            ) : historyError ? (
              <div className="ai-error" role="alert">
                <p>{historyError}</p>
                <button type="button" onClick={() => void openHistory()} className="ai-action-button">Try again</button>
              </div>
            ) : conversations.length === 0 ? (
              <p className="ai-note">No saved AI chats yet. Your chats with Kronizen AI will appear here.</p>
            ) : visibleConversations.length === 0 ? (
              <p className="ai-note">No saved chats match “{historyQuery.trim()}”. Try a different search.</p>
            ) : (
              groupAiConversations(visibleConversations).map(group => (
                <section key={group.label} aria-label={`${group.label} AI chats`}>
                  <h3 className="ai-history-group">{group.label} · {group.items.length}</h3>
                  <ul className="ai-history-list">
                    {group.items.map(c => (
                      <Fragment key={c.id}>
                      <li className="ai-history-row">
                        <button
                          type="button"
                          onClick={() => void openConversation(c.id)}
                          aria-current={c.id === agentConvId ? 'true' : undefined}
                          className={`ai-history-main ${c.id === agentConvId ? 'is-active' : ''}`}
                        >
                          <span className="ai-history-title">{c.pinned ? '📌 ' : ''}{c.title}</span>
                          <span className="ai-note">
                            {c.messageCount} message{c.messageCount === 1 ? '' : 's'}
                            {c.updatedAt ? ` · ${c.updatedAt.toLocaleDateString()}` : ''}
                            {c.id === agentConvId ? ' · Current' : ''}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void togglePin(c)}
                          aria-label={c.pinned ? `Unpin chat ${c.title}` : `Pin chat ${c.title}`}
                          aria-pressed={!!c.pinned}
                          className={`ai-icon-button${c.pinned ? ' ai-pin-active' : ''}`}
                        >
                          <Pin className="w-4 h-4" aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() => { setRenamingId(c.id); setRenameText(c.title) }}
                          aria-label={`Rename chat ${c.title}`}
                          className="ai-icon-button"
                        >
                          <Pencil className="w-4 h-4" aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={e => requestDeleteConversation(c, e.currentTarget)}
                          aria-label={`Delete AI chat ${c.title}`}
                          className="ai-icon-button"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden />
                        </button>
                      </li>
                      {renamingId === c.id && (
                        <li className="ai-rename-row">
                          <input
                            value={renameText}
                            onChange={e => setRenameText(e.target.value)}
                            maxLength={120}
                            aria-label="New chat title"
                            autoFocus
                            onKeyDown={e => { if (e.key === 'Enter') void submitRename(c); if (e.key === 'Escape') setRenamingId(null) }}
                          />
                          <button type="button" className="ai-action-button" onClick={() => void submitRename(c)} aria-label="Save title">
                            <Check className="w-4 h-4" aria-hidden /> Save
                          </button>
                          <button type="button" className="ai-action-button" onClick={() => setRenamingId(null)} aria-label="Cancel rename">
                            <X className="w-4 h-4" aria-hidden /> Cancel
                          </button>
                        </li>
                      )}
                      </Fragment>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </div>
        </div>
      )}

      {confirmClear && (
        <div className="ai-dialog-scrim" onClick={() => { setConfirmClear(false); clearButtonRef.current?.focus({ preventScroll: true }) }}>
          <div
            ref={clearDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="kbai-clear-title"
            aria-describedby="kbai-clear-desc"
            tabIndex={-1}
            className="ai-dialog ai-dialog-small"
            onClick={e => e.stopPropagation()}
          >
            <h2 id="kbai-clear-title" className="ai-dialog-title">Delete “{currentChatTitle}”?</h2>
            <p id="kbai-clear-desc" className="ai-note">
              {agentConvId != null
                ? `This permanently deletes ${currentMessageCount} message${currentMessageCount === 1 ? '' : 's'} from your account. It cannot be undone and there is no restore.`
                : `This clears ${currentMessageCount} message${currentMessageCount === 1 ? '' : 's'} from this device. It cannot be undone.`}
            </p>
            {clearError && <p role="alert" className="ai-note">{clearError}</p>}
            <div className="ai-dialog-actions">
              <button
                ref={clearCancelRef}
                type="button"
                disabled={clearing}
                onClick={() => { setConfirmClear(false); clearButtonRef.current?.focus({ preventScroll: true }) }}
                className="ai-secondary-button"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void clearChat()}
                disabled={clearing}
                className="ai-danger-button"
              >
                {clearing ? 'Deleting…' : 'Delete chat'}
              </button>
            </div>
          </div>
        </div>
      )}
      {pendingDelete && (
        <div className="ai-dialog-scrim ai-dialog-scrim-top" onClick={cancelDeleteConversation}>
          <div
            ref={deleteDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="kbai-delete-title"
            aria-describedby="kbai-delete-desc"
            tabIndex={-1}
            className="ai-dialog ai-dialog-small"
            onClick={e => e.stopPropagation()}
          >
            <h2 id="kbai-delete-title" className="ai-dialog-title">Delete “{pendingDelete.title}”?</h2>
            <p id="kbai-delete-desc" className="ai-note">
              This permanently deletes {pendingDelete.messageCount} message{pendingDelete.messageCount === 1 ? '' : 's'} from your account. It cannot be undone and there is no restore.
            </p>
            {deleteError && (
              <div className="ai-error" role="alert">
                <p>{deleteError}</p>
              </div>
            )}
            <div className="ai-dialog-actions">
              <button
                ref={deleteCancelRef}
                type="button"
                onClick={cancelDeleteConversation}
                disabled={deleting}
                className="ai-secondary-button"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void confirmDeleteConversation()}
                disabled={deleting}
                className="ai-danger-button"
              >
                {deleting ? 'Deleting…' : 'Delete chat permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}
