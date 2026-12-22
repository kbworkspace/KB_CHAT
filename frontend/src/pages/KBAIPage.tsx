import { useState, useRef, useEffect, lazy, Suspense } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowLeft, Send, Trash2, Copy, Check, Square, Image as ImageIcon,
  Download, Paperclip, X, Search, MessageCircle, History, Plus, RotateCcw, ChevronDown,
} from 'lucide-react'
import { aiApi, agentApi } from '../services/api'
import { IMAGE_MODELS, type ImageModelId } from '../components/AiArtDialog'
import { useAuthStore } from '../store/auth'
import { useFocusTrap } from '../hooks/useDismiss'
import {
  AI_LIMITS, agentConvKey, readAgentConvId,
  normalizeAiMessages, normalizeAiConversations, groupAiConversations, filterAiConversations,
  validateAiAttachment, isAudioFile, aiStatusLabel, aiErrorMessage,
  type AiMode, type AiConversationSummary,
} from '../utils/ai'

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
      <a href={url} target="_blank" rel="noreferrer" className="ai-text-button">
        <Download className="w-4 h-4" aria-hidden /> Open full size
      </a>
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
  const [confirmClear, setConfirmClear] = useState(false)
  const [clearing, setClearing] = useState(false)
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
  const nearBottomRef = useRef(true)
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
    setClearing(true)
    try {
      // Real delete: the server thread is removed, not just forgotten.
      if (agentConvId != null) await agentApi.removeConversation(agentConvId)
    } catch {
      // Still clear locally; the thread may already be gone server-side.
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
      const r: any = await aiApi.generateImage(prompt, imageModel)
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

  const send = async (promptText?: string, opts?: { appendUser?: boolean }) => {
    const text = (promptText ?? input).trim()
    if (!text || loading) return
    setError(null)
    setLastPrompt(text)
    if (opts?.appendUser !== false) {
      setMessages(prev => [...prev, { role: 'user', content: text, timestamp: new Date() }])
    }
    setInput('')
    abortRef.current = new AbortController()
    const signal = abortRef.current.signal
    setLoading(true)
    const pushReply = (reply: string) => {
      setMessages(prev => [...prev, { role: 'assistant' as const, content: reply, timestamp: new Date() }])
    }
    try {
      const full = await agentApi.chatStream(text, agentConvId, {
        onConversation: (id, provider) => {
          persistAgentConv(id)
          if (provider) {
            setAiStatus(s => ({ live: provider.toLowerCase() !== 'mock', provider, model: s?.model }))
          }
        },
        onFinal: pushReply,
      }, signal)
      if (!full.trim()) {
        setError('Kronizen AI returned an empty reply. Please try again.')
      }
    } catch (streamError: any) {
      if (!signal.aborted) {
        // Stream failed: fall back to the non-streaming turn.
        try {
          const res: any = await agentApi.chat(text, agentConvId)
          persistAgentConv(res.data?.conversation_id)
          if (res.data?.provider) {
            setAiStatus(s => ({ live: String(res.data.provider).toLowerCase() !== 'mock', provider: res.data.provider, model: s?.model }))
          }
          if (typeof res.data?.response === 'string' && res.data.response.trim()) {
            pushReply(res.data.response)
          } else {
            setError('Kronizen AI returned an empty reply. Please try again.')
          }
        } catch (e: any) {
          setError(aiErrorMessage(e ?? streamError))
        }
      }
    }
    abortRef.current = null
    setLoading(false)
    inputRef.current?.focus()
  }

  const sendSearch = async (queryText?: string) => {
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
      setMessages(prev => [...prev, {
        role: 'assistant',
        content: summary || (hits.length ? `Found ${hits.length} match${hits.length === 1 ? '' : 'es'}.` : 'No matching messages found.'),
        timestamp: new Date(),
        hits,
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
              onClick={() => setConfirmClear(true)}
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
                  <>
                    {m.fileName && (
                      <span className="ai-file-chip">
                        <Paperclip className="w-4 h-4" aria-hidden />
                        <span className="ai-file-name">{m.fileName}</span>
                      </span>
                    )}
                    <span className="ai-user-text">{m.content}</span>
                  </>
                ) : m.content ? (
                  <Suspense fallback={<span className="ai-user-text">{m.content}</span>}>
                    <AiMarkdown text={m.content} />
                  </Suspense>
                ) : (
                  <span className="ai-note" role="status">Working…</span>
                )}

                {m.role === 'assistant' && m.hits && m.hits.length > 0 && (
                  <div className="ai-hits">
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
                          <span className="ai-hit-title">{h.sender} <span className="ai-hit-in">in {h.conversation}</span></span>
                          <span className="ai-hit-body">{h.content}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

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
                  {i === lastAssistantIdx && lastPrompt && mode === 'chat' && (
                    <button
                      type="button"
                      onClick={retryLast}
                      disabled={busy}
                      aria-label="Ask again"
                      className="ai-action-button"
                    >
                      <RotateCcw className="w-4 h-4" aria-hidden />
                      Ask again
                    </button>
                  )}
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
                      <li key={c.id} className="ai-history-row">
                        <button
                          type="button"
                          onClick={() => void openConversation(c.id)}
                          aria-current={c.id === agentConvId ? 'true' : undefined}
                          className={`ai-history-main ${c.id === agentConvId ? 'is-active' : ''}`}
                        >
                          <span className="ai-history-title">{c.title}</span>
                          <span className="ai-note">
                            {c.messageCount} message{c.messageCount === 1 ? '' : 's'}
                            {c.updatedAt ? ` · ${c.updatedAt.toLocaleDateString()}` : ''}
                            {c.id === agentConvId ? ' · Current' : ''}
                          </span>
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
            <div className="ai-dialog-actions">
              <button
                ref={clearCancelRef}
                type="button"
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
