import { useState, useRef, useEffect, lazy, Suspense } from 'react'
import { Send, Plus, FileSearch, Database, X, Square, Copy, Check, RotateCcw, Volume2, Share2, History, Undo2, Zap } from 'lucide-react'
import { AiFace } from './AiFace'
import { AiSuggestions } from './AiSuggestions'
import { agentApi, type AgentActionPlan, type AgentPlannedAction } from '../services/api'
import { useChatStore } from '../store/chat'
import './phase39.css'
import { useAuthStore } from '../store/auth'
import {
  AI_LIMITS, agentConvKey, readAgentConvId,
  normalizeAiMessages, aiErrorMessage, aiFollowUps,
} from '../utils/ai'
import { speechSupported, speakText, stopSpeak } from '../utils/speech'

const AiMarkdown = lazy(() => import('./AiMarkdown'))

/** Phase 39 action cards attached to an assistant message. */
type ActionCard =
  | { kind: 'confirm'; action: AgentPlannedAction; state: 'pending' | 'executing' | 'cancelled' }
  | { kind: 'clarify'; candidates: { label: string; params?: Record<string, any> }[]; originalText: string; state: 'pending' | 'chosen' }
  | {
      kind: 'result'; ok: boolean; message: string
      link?: { conversation_id?: number; channel_id?: number; label?: string } | null
      undo?: { type: string; params?: Record<string, any>; label?: string } | null
      state: 'done' | 'undoing' | 'undone'
    }

interface AgentMessage {
  id?: number
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: Date
  card?: ActionCard
}

export const AGENT_ACTION_CHIPS = [
  'Send hi to Kb',
  'Create a group with Kb',
  'Summarize Kb',
  'Mute Demo',
]

export function AgentPanel({
  onClose,
  onMinimize,
}: {
  onClose: () => void
  onMinimize?: () => void
}) {
  const [messages, setMessages] = useState<AgentMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  // Which brain answered last: a real model ('live') or built-in tips ('mock').
  const [provider, setProvider] = useState<string | null>(null)
  const live = !!provider && provider.toLowerCase() !== 'mock'
  const [error, setError] = useState<string | null>(null)
  const [lastPrompt, setLastPrompt] = useState<string | null>(null)
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)
  const [speakingIdx, setSpeakingIdx] = useState<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [conversationId, setConversationId] = useState<number | null>(() =>
    readAgentConvId(localStorage, useAuthStore.getState().user?.id),
  )
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const user = useAuthStore(s => s.user)
  // Code search over the server's code index (existing retrieve endpoint).
  const [showCode, setShowCode] = useState(false)
  const [codeQuery, setCodeQuery] = useState('')
  const [codeResults, setCodeResults] = useState<any[]>([])
  const [codeLoading, setCodeLoading] = useState(false)
  const [codeSearched, setCodeSearched] = useState(false)
  const codeAbortRef = useRef<AbortController | null>(null)
  // Code index state (existing index/status + incremental index endpoints).
  const [indexInfo, setIndexInfo] = useState<{ total_vectors?: number } | null>(null)
  const [indexLoading, setIndexLoading] = useState(false)
  const [indexMsg, setIndexMsg] = useState<string | null>(null)
  // Phase 39: action audit log (header toggle).
  const [showLog, setShowLog] = useState(false)
  const [logRows, setLogRows] = useState<any[]>([])
  const [logLoading, setLogLoading] = useState(false)
  const [logError, setLogError] = useState<string | null>(null)
  const msgIdRef = useRef(1)
  const nextId = () => msgIdRef.current++

  useEffect(() => {
    scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight)
  }, [messages])

  // Restore persisted history for the active agent conversation.
  useEffect(() => {
    if (!conversationId) return
    let cancelled = false
    agentApi.history(conversationId).then((res: any) => {
      if (cancelled || !res?.success) return
      setMessages(normalizeAiMessages(res.data?.messages).map((m: any) => ({ ...m, id: nextId() })))
    }).catch(() => {
      // Conversation was deleted elsewhere — start fresh.
      if (!cancelled) {
        const key = agentConvKey(user?.id)
        if (key) localStorage.removeItem(key)
        localStorage.removeItem('kb_agent_conv_id')
        setConversationId(null)
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const persistConversation = (id: number | null | undefined) => {
    if (id == null) return
    setConversationId(id)
    const key = agentConvKey(user?.id)
    if (key) localStorage.setItem(key, String(id))
  }

  const newChat = async () => {
    if (loading) return
    setMessages([])
    setError(null)
    setLastPrompt(null)
    setConversationId(null)
    const key = agentConvKey(user?.id)
    if (key) localStorage.removeItem(key)
    localStorage.removeItem('kb_agent_conv_id')
    inputRef.current?.focus()
  }

  const patchMessage = (id: number, patch: Partial<AgentMessage>) =>
    setMessages(prev => prev.map(m => (m.id === id ? { ...m, ...patch } : m)))

  const appendMessage = (m: Omit<AgentMessage, 'id' | 'timestamp'>): number => {
    const id = nextId()
    setMessages(prev => [...prev, { ...m, id, timestamp: new Date() }])
    return id
  }

  const loadLog = async () => {
    if (typeof agentApi.actionLog !== 'function') { setLogError('Action log is not available yet.'); return }
    setLogLoading(true)
    setLogError(null)
    try {
      const res: any = await agentApi.actionLog()
      const rows = res?.data ?? res
      setLogRows(Array.isArray(rows) ? rows : [])
    } catch {
      setLogError('Could not load the action log — try again.')
    } finally {
      setLogLoading(false)
    }
  }

  useEffect(() => {
    if (showLog) void loadLog()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLog])

  /** Execute a planned action and swap its card for the result card. */
  const executePlanned = async (action: AgentPlannedAction, msgId: number) => {
    patchMessage(msgId, { card: { kind: 'confirm', action, state: 'executing' } })
    try {
      const res: any = await agentApi.executeAction({ type: action.type, params: action.params || {} })
      const data = res?.data ?? res ?? {}
      const ok = data.ok !== false && res?.success !== false
      patchMessage(msgId, {
        card: {
          kind: 'result', ok,
          message: String(data.message || (ok ? 'Done.' : 'That action could not be completed.')),
          link: data.link || null,
          undo: ok ? (data.undo || null) : null,
          state: 'done',
        },
      })
    } catch (e: any) {
      patchMessage(msgId, {
        card: {
          kind: 'result', ok: false, state: 'done', link: null, undo: null,
          message: String(e?.response?.data?.detail || e?.response?.data?.message || 'That action failed — nothing was changed. Try again.'),
        },
      })
    }
    if (showLog) void loadLog()
  }

  const confirmAction = (msgId: number, card: Extract<ActionCard, { kind: 'confirm' }>) => {
    if (card.state !== 'pending') return
    void executePlanned(card.action, msgId)
  }

  const cancelAction = (msgId: number, card: Extract<ActionCard, { kind: 'confirm' }>) =>
    patchMessage(msgId, { card: { ...card, state: 'cancelled' } })

  const undoResult = async (msgId: number, card: Extract<ActionCard, { kind: 'result' }>) => {
    if (!card.undo || card.state !== 'done') return
    patchMessage(msgId, { card: { ...card, state: 'undoing' } })
    try {
      const res: any = await agentApi.undoAction(card.undo)
      const data = res?.data ?? res ?? {}
      if (data.ok === false || res?.success === false) throw new Error(data.message || 'undo failed')
      patchMessage(msgId, {
        card: { ...card, state: 'undone', undo: null, message: String(data.message || 'Undone.') },
      })
    } catch (e: any) {
      patchMessage(msgId, {
        card: {
          ...card, state: 'done',
          message: String(e?.response?.data?.detail || e?.message || 'Undo failed — the action is still in place.'),
        },
      })
    }
    if (showLog) void loadLog()
  }

  const openLinkedChat = (conversationId: number) => {
    window.dispatchEvent(new CustomEvent('kb:open-conversation', { detail: { id: conversationId } }))
    onClose()
  }

  /**
   * Handle a plan result. Returns 'chat' when the caller should fall
   * through to the existing streaming chat; everything else is rendered
   * here (answer / clarify candidates / confirm card / immediate result).
   * A requires_confirmation action is NEVER executed before Confirm.
   */
  const handlePlan = (plan: AgentActionPlan, originalText: string): 'chat' | 'handled' => {
    if (!plan || plan.kind === 'chat') return 'chat'
    if (plan.kind === 'answer') {
      appendMessage({ role: 'assistant', content: String(plan.answer || '').trim() || 'Done.' })
      return 'handled'
    }
    if (plan.kind === 'clarify') {
      const candidates = Array.isArray(plan.candidates) ? plan.candidates.filter(c => c?.label) : []
      if (candidates.length === 0) {
        appendMessage({ role: 'assistant', content: String(plan.answer || 'Could you say a bit more about what you mean?') })
        return 'handled'
      }
      appendMessage({
        role: 'assistant',
        content: String(plan.answer || 'Which one do you mean?'),
        card: { kind: 'clarify', candidates, originalText, state: 'pending' },
      })
      return 'handled'
    }
    if (plan.kind === 'action' && plan.action?.type) {
      const action = plan.action
      const msgId = appendMessage({
        role: 'assistant', content: '',
        card: { kind: 'confirm', action, state: action.requires_confirmation ? 'pending' : 'executing' },
      })
      if (!action.requires_confirmation) void executePlanned(action, msgId)
      return 'handled'
    }
    return 'chat'
  }

  const chooseCandidate = async (
    msgId: number,
    card: Extract<ActionCard, { kind: 'clarify' }>,
    candidate: { label: string; params?: Record<string, any> },
  ) => {
    if (card.state !== 'pending' || loading) return
    patchMessage(msgId, { card: { ...card, state: 'chosen' } })
    appendMessage({ role: 'user', content: candidate.label })
    setError(null)
    setLoading(true)
    try {
      // A candidate carrying an action type goes through the same
      // confirm gate; otherwise re-plan the original request with the
      // candidate's params as the disambiguation.
      if (candidate.params?.type) {
        const action: AgentPlannedAction = {
          type: String(candidate.params.type),
          title: candidate.label,
          params: candidate.params.params || candidate.params,
          requires_confirmation: candidate.params.requires_confirmation !== false,
          destructive: !!candidate.params.destructive,
        }
        handlePlan({ kind: 'action', action }, card.originalText)
        return
      }
      const res: any = await agentApi.planAction(
        card.originalText,
        useChatStore.getState().currentConversationId,
        candidate.params,
      )
      const plan = (res?.data ?? res) as AgentActionPlan
      if (handlePlan(plan, card.originalText) === 'chat') {
        await streamReply(card.originalText, appendMessage({ role: 'assistant', content: '' }), 'normal')
      }
    } catch (e: any) {
      setError(aiErrorMessage(e))
    } finally {
      setLoading(false)
      inputRef.current?.focus()
    }
  }

  /** Existing streaming chat into an already-appended assistant slot. */
  const streamReply = async (currentInput: string, slotId: number, mode: 'normal' | 'regenerate') => {
    abortRef.current = new AbortController()
    const signal = abortRef.current.signal
    const fillSlot = (text: string) => patchMessage(slotId, { content: text })
    const dropSlot = () => setMessages(prev => prev.filter(m => m.id !== slotId))
    let streamed = ''
    let partialError = false
    try {
      const full = await agentApi.chatStream(currentInput, conversationId, {
        mode: mode === 'regenerate' && conversationId != null ? 'regenerate' : 'normal',
        onConversation: (id, provider) => {
          persistConversation(id)
          if (provider) setProvider(provider)
        },
        onToken: (delta) => { streamed += delta; fillSlot(streamed) },
        onError: () => { partialError = true },
        onFinal: fillSlot,
      }, signal)
      if (partialError && full.trim()) setError('Reply was cut short — partial answer shown.')
      if (!full.trim() && !signal.aborted) {
        dropSlot()
        setError('Kronizen AI returned an empty reply. Please try again.')
      }
    } catch (streamError: any) {
      if (streamed.trim()) {
        fillSlot(streamed)
        setError(signal.aborted ? 'Stopped — partial answer shown.' : 'Reply was cut short — partial answer shown.')
      } else if (!signal.aborted) {
        try {
          const res = await agentApi.chat(currentInput, conversationId, mode === 'regenerate' && conversationId != null ? 'regenerate' : 'normal')
          persistConversation(res.data?.conversation_id)
          if (res.data?.provider) setProvider(res.data.provider)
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
      } else {
        dropSlot()
      }
    } finally {
      abortRef.current = null
    }
  }

  const send = async (promptText?: string, opts?: { appendUser?: boolean; regenerate?: boolean }) => {
    const currentInput = (promptText ?? input).trim()
    if (!currentInput || loading) return
    setError(null)
    setLastPrompt(currentInput)
    setInput('')
    setLoading(true)
    stopSpeak()
    setSpeakingIdx(null)
    try {
      if (opts?.regenerate) {
        const last = [...messages].reverse().find(m => m.role === 'assistant')
        const slotId = last?.id ?? appendMessage({ role: 'assistant', content: '' })
        if (last?.id != null) patchMessage(slotId, { content: '', card: undefined })
        await streamReply(currentInput, slotId, 'regenerate')
        return
      }
      if (opts?.appendUser !== false) appendMessage({ role: 'user', content: currentInput })

      // Phase 39: plan first — actions/answers/clarifications are
      // handled as cards; plain chat falls through to streaming. If
      // planning itself is unavailable, keep the existing chat working
      // rather than breaking the assistant.
      let handled = false
      if (typeof agentApi.planAction === 'function') {
        abortRef.current = new AbortController()
        try {
          const res: any = await agentApi.planAction(
            currentInput,
            useChatStore.getState().currentConversationId,
            undefined,
            abortRef.current.signal,
          )
          handled = handlePlan((res?.data ?? res) as AgentActionPlan, currentInput) === 'handled'
        } catch (e: any) {
          if (abortRef.current.signal.aborted) return
          handled = false
        } finally {
          abortRef.current = null
        }
      }
      if (!handled) {
        await streamReply(currentInput, appendMessage({ role: 'assistant', content: '' }), 'normal')
      }
    } finally {
      setLoading(false)
      inputRef.current?.focus()
    }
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


  const searchCode = async () => {
    const q = codeQuery.trim()
    if (!q || codeLoading) return
    codeAbortRef.current?.abort()
    const ctrl = new AbortController()
    codeAbortRef.current = ctrl
    setCodeLoading(true)
    setCodeSearched(false)
    try {
      const res: any = await agentApi.retrieve(q, 5, ctrl.signal)
      if (ctrl.signal.aborted) return
      const rows = res?.data?.results ?? res?.results
      setCodeResults(Array.isArray(rows) ? rows : [])
    } catch (e: any) {
      if (ctrl.signal.aborted || e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError') return
      setCodeResults([])
    }
    if (codeAbortRef.current === ctrl) codeAbortRef.current = null
    setCodeLoading(false)
    setCodeSearched(true)
  }

  const loadIndexStatus = async () => {
    try {
      const res: any = await agentApi.indexStatus()
      const info = res?.data ?? res
      if (info && typeof info.total_vectors === 'number') setIndexInfo(info)
    } catch {
      /* index status is best-effort; the section explains on failure */
    }
  }

  const refreshIndex = async () => {
    if (indexLoading) return
    setIndexLoading(true)
    setIndexMsg(null)
    try {
      // Incremental only: full reindex is admin-gated server-side.
      const res: any = await agentApi.index(true)
      const msg = String(res?.data?.message ?? res?.message ?? '').trim()
      const total = res?.data?.total_vectors ?? res?.total_vectors
      if (typeof total === 'number') setIndexInfo({ total_vectors: total })
      setIndexMsg(msg || 'Index refreshed.')
    } catch (e: any) {
      const status = e?.response?.status
      setIndexMsg(status === 403
        ? 'Index refresh needs admin rights on the server.'
        : 'Could not refresh the index — try again in a moment.')
    }
    setIndexLoading(false)
  }

  useEffect(() => {
    if (showCode && !indexInfo) void loadIndexStatus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCode])

  useEffect(() => () => { codeAbortRef.current?.abort() }, [])

  return (
    <div className="agent-panel flex flex-col h-full bg-card">
      {/* Header */}
      <div className="ai-panel-header shrink-0 px-2 py-1 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0 pl-1">
          <span
            title={live ? 'Connected to a live AI model' : 'Answering from the built-in Kronizen help guide'}
            className={`inline-block w-2 h-2 shrink-0 rounded-full ${live ? 'bg-emerald-400' : 'bg-amber-400'}`}
          />
          <h2 className="text-sm font-semibold whitespace-nowrap">Kronizen Assistant</h2>
          <span className="sr-only" role="status">
            {loading ? 'Working…' : provider ? (live ? 'Live AI' : 'Help-guide mode') : 'Ask about Kronizen'}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={() => setShowLog(v => !v)} className={`icon-btn ai-panel-icon-button ${showLog ? 'text-primary' : ''}`} title="Agent action log" aria-label="Toggle agent action log" aria-expanded={showLog}>
            <History className="w-4 h-4" />
          </button>
          <button onClick={() => setShowCode(v => !v)} className={`icon-btn ai-panel-icon-button ${showCode ? 'text-primary' : ''}`} title="Code search" aria-label="Toggle code search" aria-expanded={showCode}>
            <FileSearch className="w-4 h-4" />
          </button>
          <button onClick={newChat} className="icon-btn ai-panel-icon-button" title="New chat" aria-label="New chat">
            <Plus className="w-4 h-4" />
          </button>
          {onMinimize && (
            <button onClick={onMinimize} className="icon-btn ai-panel-icon-button" title="Minimize" aria-label="Minimize assistant">
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>
          )}
          <button onClick={onClose} className="icon-btn ai-panel-icon-button" title="Close" aria-label="Close assistant">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="ai-panel-scroll flex-1 overflow-y-auto p-3 space-y-3 min-h-0">
        {messages.length === 0 && (
          <div className="ai-panel-empty">
            <AiFace size={40} state="idle" />
            <div>
              <p className="text-sm font-semibold">How can I help with Kronizen?</p>
              <p className="text-xs text-muted-foreground mt-1">Features, settings, or troubleshooting.</p>
            </div>
            <AiSuggestions disabled={loading} onSelect={q => void send(q)} />
            <p className="text-xs font-semibold mt-1">Or ask me to do something — I&apos;ll confirm before acting:</p>
            <div className="ai-chip-row" aria-label="Agent action examples">
              {AGENT_ACTION_CHIPS.map(c => (
                <button key={c} type="button" className="ai-chip" disabled={loading} onClick={() => void send(c)}>
                  <Zap className="w-3.5 h-3.5 inline mr-1" aria-hidden />{c}
                </button>
              ))}
            </div>
            <p className="ai-empty-privacy">AI can make mistakes — check important answers. Don&apos;t share passwords or secret keys.</p>
          </div>
        )}
        {messages.map((m, i) => (
          <article key={m.id ?? i} className={`ai-message is-${m.role === 'user' ? 'user' : 'assistant'}`}>
            <p className="ai-message-role">{m.role === 'user' ? 'You' : 'Kronizen AI'}</p>
            <div className="ai-message-body">
              {m.role === 'user' ? (
                <span className="ai-user-text">{m.content}</span>
              ) : m.content ? (
                <Suspense fallback={<span className="ai-user-text">{m.content}</span>}>
                  <AiMarkdown text={m.content} />
                </Suspense>
              ) : m.card ? null : (
                <span className="ai-note" role="status">Working…</span>
              )}
            </div>
            {m.card?.kind === 'confirm' && (
              <div className={`kz39-action ${m.card.action.destructive ? 'is-destructive' : ''}`} role="group" aria-label={m.card.action.title || 'Confirm action'}>
                <p className="kz39-action-title"><Zap className="w-4 h-4" aria-hidden />{m.card.action.title || 'Do this?'}</p>
                {m.card.action.summary && <p className="kz39-action-summary">{m.card.action.summary}</p>}
                {m.card.state === 'pending' && (
                  <div className="kz39-action-btns">
                    <button type="button" className={`kz39-action-btn ${m.card.action.destructive ? 'is-danger' : 'is-primary'}`} onClick={() => m.id != null && m.card?.kind === 'confirm' && confirmAction(m.id, m.card)}>
                      {m.card.action.destructive ? 'Yes, do it' : 'Confirm'}
                    </button>
                    <button type="button" className="kz39-action-btn" onClick={() => m.id != null && m.card?.kind === 'confirm' && cancelAction(m.id, m.card)}>Cancel</button>
                  </div>
                )}
                {m.card.state === 'executing' && <p className="kz39-action-done" role="status">Working…</p>}
                {m.card.state === 'cancelled' && <p className="kz39-action-done">Cancelled — nothing was done.</p>}
              </div>
            )}
            {m.card?.kind === 'clarify' && (
              <div className="kz39-candidates">
                {m.card.candidates.map((c, ci) => (
                  <button
                    key={`${c.label}-${ci}`}
                    type="button"
                    className="kz39-candidate"
                    disabled={m.card?.kind !== 'clarify' || m.card.state !== 'pending' || loading}
                    onClick={() => m.id != null && m.card?.kind === 'clarify' && void chooseCandidate(m.id, m.card, c)}
                  >{c.label}</button>
                ))}
              </div>
            )}
            {m.card?.kind === 'result' && (
              <div className={`kz39-action ${m.card.ok ? '' : 'is-error'}`} role="status">
                <p className="kz39-action-summary" style={{ marginTop: 0 }}>{m.card.message}</p>
                {(m.card.link?.conversation_id != null || (m.card.undo && m.card.state !== 'undone')) && (
                  <div className="kz39-action-btns">
                    {m.card.link?.conversation_id != null && (
                      <button type="button" className="kz39-action-btn is-primary" onClick={() => m.card?.kind === 'result' && m.card.link?.conversation_id != null && openLinkedChat(m.card.link.conversation_id)}>
                        {m.card.link.label || 'Open chat'}
                      </button>
                    )}
                    {m.card.undo && m.card.state !== 'undone' && (
                      <button type="button" className="kz39-action-btn" disabled={m.card.state === 'undoing'} onClick={() => m.id != null && m.card?.kind === 'result' && void undoResult(m.id, m.card)}>
                        <Undo2 className="w-4 h-4" aria-hidden />{m.card.state === 'undoing' ? 'Undoing…' : (m.card.undo.label || 'Undo')}
                      </button>
                    )}
                  </div>
                )}
                {m.card.state === 'undone' && <p className="kz39-action-done">Undone.</p>}
              </div>
            )}
            {m.role === 'assistant' && m.content && (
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
                <button type="button" onClick={() => { if (navigator.share) void navigator.share({ title: 'Kronizen AI', text: m.content }).catch(() => {}); else void copyMessage(m.content, i) }} aria-label="Share reply" className="ai-action-button">
                  <Share2 className="w-4 h-4" aria-hidden /> Share
                </button>
                {speechSupported() && (
                  <button type="button" onClick={() => {
                    if (speakingIdx === i) { stopSpeak(); setSpeakingIdx(null) }
                    else if (speakText(m.content, () => setSpeakingIdx(null))) setSpeakingIdx(i)
                  }} aria-label={speakingIdx === i ? 'Stop reading aloud' : 'Listen to reply'} aria-pressed={speakingIdx === i} className="ai-action-button">
                    {speakingIdx === i ? <Square className="w-4 h-4" aria-hidden /> : <Volume2 className="w-4 h-4" aria-hidden />}
                    {speakingIdx === i ? 'Stop' : 'Listen'}
                  </button>
                )}
                {i === messages.length - 1 && lastPrompt && (
                  <button
                    type="button"
                    onClick={() => void send(lastPrompt, { appendUser: false, regenerate: true })}
                    disabled={loading}
                    aria-label="Regenerate answer"
                    className="ai-action-button"
                  >
                    <RotateCcw className="w-4 h-4" aria-hidden />
                    Regenerate
                  </button>
                )}
              </div>
            )}
            {i === messages.length - 1 && m.role === 'assistant' && m.content && !loading && (
              <div className="ai-chip-row ai-followups" aria-label="Follow-up ideas">
                {aiFollowUps(m.content).map(f => (
                  <button key={f} type="button" className="ai-chip" onClick={() => void send(f)}>{f}</button>
                ))}
              </div>
            )}
          </article>
        ))}
        {error && (
          <div className="ai-error" role="alert">
            <p>{error}</p>
            {lastPrompt && (
              <button
                type="button"
                onClick={() => void send(lastPrompt, { appendUser: false })}
                disabled={loading}
                className="ai-action-button"
              >
                <RotateCcw className="w-4 h-4" aria-hidden />
                Try again
              </button>
            )}
          </div>
        )}
      </div>

      {/* Phase 39: agent action audit log */}
      {showLog && (
        <div className="kz39-log" aria-label="Agent action log">
          <p className="kz39-log-title">Recent agent actions</p>
          {logLoading ? (
            <p className="kz39-log-empty" role="status">Loading…</p>
          ) : logError ? (
            <div className="kz39-log-empty" role="alert">
              {logError}{' '}
              <button type="button" className="ai-action-button" onClick={() => void loadLog()}>Retry</button>
            </div>
          ) : logRows.length === 0 ? (
            <p className="kz39-log-empty">No actions yet. Ask me to do something and it will show up here.</p>
          ) : (
            logRows.map((row: any, i: number) => (
              <div key={row.id ?? row.log_id ?? i} className="kz39-log-row">
                <div className="kz39-log-main">
                  <p className="kz39-log-name">{row.title || row.summary || row.action_type || row.type || 'Action'}</p>
                  {(row.message || row.status) && (
                    <p className="kz39-log-sub">{row.message || row.status}{row.ok === false ? ' · failed' : ''}</p>
                  )}
                </div>
                {row.created_at && (
                  <span className="kz39-log-time">{new Date(row.created_at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* Code search over the server code index */}
      {showCode && (
        <div className="shrink-0 border-t border-border p-3 space-y-2 max-h-[45%] overflow-y-auto min-h-0">
          <div className="flex gap-2">
            <label htmlFor="agent-code-query" className="sr-only">Search codebase</label>
            <input
              id="agent-code-query"
              value={codeQuery}
              onChange={e => setCodeQuery(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void searchCode() }}
              placeholder="Search Kronizen code…"
              className="ai-panel-input flex-1 min-w-0 px-3 py-2 rounded-xl bg-secondary text-sm min-h-[44px]"
            />
            <button
              onClick={() => void searchCode()}
              disabled={!codeQuery.trim() || codeLoading}
              className="shrink-0 px-3 rounded-xl bg-primary text-primary-foreground text-xs font-semibold disabled:opacity-40 min-h-[44px] min-w-[44px]"
              aria-label="Search codebase"
            >
              {codeLoading ? '…' : 'Go'}
            </button>
          </div>
          {codeLoading ? (
            <p className="text-xs text-muted-foreground" aria-label="Searching codebase">Searching…</p>
          ) : codeSearched && codeResults.length === 0 ? (
            <p className="text-xs text-muted-foreground">No code matches found.</p>
          ) : (
            codeResults.map((r: any, i: number) => (
              <div key={`${r.file_path}:${r.start_line}:${i}`} className="rounded-xl bg-secondary/60 border border-border/50 px-2.5 py-2 min-w-0">
                <p className="text-xs font-semibold truncate" title={r.file_path}>
                  {r.file_path}{typeof r.start_line === 'number' ? `:${r.start_line}` : ''}
                </p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {[r.name, r.language, r.chunk_type].filter(Boolean).join(' · ')}
                  {typeof r.score === 'number' ? ` · ${r.score.toFixed(2)}` : ''}
                </p>
              </div>
            ))
          )}
          <div className="flex items-center gap-2 pt-1">
            <Database className="w-3.5 h-3.5 text-muted-foreground shrink-0" aria-hidden />
            <p className="flex-1 text-[11px] text-muted-foreground min-w-0 truncate">
              {indexInfo ? `${indexInfo.total_vectors} code sections indexed` : 'Code index status unknown'}
            </p>
            <button
              onClick={() => void refreshIndex()}
              disabled={indexLoading}
              className="shrink-0 px-3 py-2 rounded-xl bg-secondary text-[11px] font-semibold disabled:opacity-40 min-h-[44px]"
              aria-label="Refresh code index"
            >
              {indexLoading ? '…' : 'Refresh'}
            </button>
          </div>
          {indexMsg && <p className="text-[11px] text-muted-foreground">{indexMsg}</p>}
        </div>
      )}

      {/* Input */}
      <div className="shrink-0 p-3 pb-[max(16px,env(safe-area-inset-bottom))] border-t border-border">
        <div className="flex gap-2 items-end">
          <textarea
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send()
              }
            }}
            aria-label="Ask Kronizen assistant"
            aria-describedby="agent-composer-hint"
            placeholder="Ask anything, or say: Send hi to Kb..."
            rows={1}
            maxLength={AI_LIMITS.chat}
            className="ai-panel-textarea flex-1 min-w-0 resize-none px-3 py-2.5 rounded-xl bg-secondary text-base max-h-24"
          />
          {loading ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              aria-label="Stop generating"
              className="ai-send-button is-stop"
            >
              <Square className="w-4 h-4" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void send()}
              disabled={!input.trim()}
              aria-label="Send message"
              className="ai-send-button"
            >
              <Send className="w-4 h-4" aria-hidden />
            </button>
          )}
        </div>
        {/* Phase 11.5: hint/counter row removed visually; instruction
            kept for screen readers, counter only near the limit. */}
        <p id="agent-composer-hint" className="sr-only">
          Enter to send · Shift+Enter for a new line · chats are saved to your account. Limit {AI_LIMITS.chat} characters.
        </p>
        {input.length >= AI_LIMITS.chat * 0.9 && (
          <p className="ai-composer-hint ai-composer-near-limit" role="status">
            <span>{AI_LIMITS.chat - input.length} characters left</span>
            <span className="ai-composer-count is-near-limit">{input.length}/{AI_LIMITS.chat}</span>
          </p>
        )}
      </div>
    </div>
  )
}