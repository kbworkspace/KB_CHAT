import { create } from 'zustand'
import { Conversation, Message } from '../types'
import { convApi, msgApi } from '../services/api'
import { useAuthStore } from './auth'
import { useSettingsStore } from './settings'
import { isGameMoveMsg } from '../utils/messageEffects'
import { shouldAutoReply, markAutoReplied, getAutoReply } from '../utils/autoReply'
import wsService from '../services/websocket'

// Wave 4B provisional bound: client keeps at most this many messages per
// conversation (newest retained). Overlap-safe: history merges dedupe by id,
// so a trimmed region simply refetches if the user scrolls back past it.
export const MAX_MESSAGES_PER_CONV = 1000

// In-flight fetch controllers + sequence numbers, keyed by scope. A newer
// fetch aborts its predecessor (tab-switch storms) and stale responses are
// discarded instead of overwriting newer state. Cancellation is never
// surfaced as a user-visible error (see isCancel below).
const fetchControllers: Record<string, AbortController> = {}
const fetchSeq: Record<string, number> = {}
// Message-jump sequence (PE-2J): rapid successive jumps must land on the
// LATEST target. The per-conv fetch guard above cannot cover this — an
// aborted/slow earlier jump still reaches its trailing pendingJump write —
// so only the newest jump is allowed to publish pendingJump.
let jumpSeq = 0

function isCancel(err: any): boolean {
  return !!err && (err.code === 'ERR_CANCELED' || err.name === 'CanceledError' || err.name === 'AbortError')
}

function trimMessages<T extends { id: number }>(list: T[]): T[] {
  return list.length > MAX_MESSAGES_PER_CONV ? list.slice(-MAX_MESSAGES_PER_CONV) : list
}

interface ChatState {
  conversations: Conversation[]
  currentConversationId: number | null
  messages: Record<number, Message[]>
  hasMore: Record<number, boolean>
  loadingConvs: boolean
  loadingMessages: Record<number, boolean>
  typingUsers: Record<number, Set<number>> // convId -> set of userIds
  onlineUsers: Set<number>
  searchQuery: string
  // Highest read cursor already persisted server-side per conversation.
  // The WS read event alone is not durable (dropped when the socket is
  // down), so acks also go over HTTP — at most one request per advance.
  persistedRead: Record<number, number>
  // Bumps whenever locally-hidden ("delete for me") messages change, so
  // list memos recompute (localStorage itself isn't reactive).
  hiddenTick: number
  bumpHiddenTick: ()=>void
  // Unsent payloads keyed by optimistic temp id — kept so a failed send
  // can be retried verbatim (including the sealed E2EE body).
  pendingSends: Record<number, PendingSend>
  // actions
  fetchConversations: (search?:string)=>Promise<void>
  setCurrent: (id:number|null)=>void
  fetchMessages: (convId:number, before?:number)=>Promise<void>
  sendMessage: (convId:number, content:string, replyTo?:number, attachmentIds?:number[], type?:string, extra?:SendExtra)=>Promise<void>
  restorePendingSends: ()=>number
  retryMessage: (tempId:number)=>Promise<void>
  retryAllFailed: (convId?:number)=>void
  addMessage: (msg:Message)=>void
  addOptimistic: (msg:Message)=>void
  replaceMessage: (tempId:number, real:Message)=>void
  removeMessage: (convId:number, msgId:number)=>void
  updateMessage: (msg:Message)=>void
  deleteMessagePlaceholder: (payload:any)=>void
  editMessage: (id:number, content:string)=>Promise<void>
  deleteMessage: (id:number)=>Promise<void>
  react: (mid:number, emoji:string)=>Promise<void>
  setTyping: (convId:number, userId:number, isTyping:boolean)=>void
  setOnline: (userId:number, isOnline:boolean)=>void
  searchMessages: (q:string, convId?:number)=>Promise<Message[]>
  pendingJump: { cid:number, mid:number, found:boolean } | null
  // Phase 27: unread snapshot captured in setCurrent BEFORE mark-read
  // zeroes the badge, so ChatView can render a stable unread divider
  // for the whole viewing session. Reset on every conversation switch.
  unreadSnapshot: { convId:number, count:number, lastReadMessageId:number|null } | null
  jumpToMessageId: (cid:number, mid:number)=>Promise<boolean>
  clearPendingJump: ()=>void
  markRead: (convId:number, lastId:number)=>void
  setMessageStatus: (convId:number, msgId:number, status:string)=>void
}

/** Per-process sequence so two sends in the same millisecond (rapid
 * 1..10 taps, double-Enter) never share a temp id and eat each other. */
let tempSeq = 0
function makeTempId(): number {
  return -(Date.now() * 1000 + (tempSeq++ % 1000))
}
/** Stable dedupe key linking optimistic row -> HTTP echo -> WS echo. */
function makeClientId(): string {
  return `c${Date.now().toString(36)}${(tempSeq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export interface SendExtra { voice_duration?:number, is_encrypted?:boolean, nonce?:string, displayContent?:string, view_once?:boolean, passport?:boolean, attachments?:any[] }
export interface PendingSend { convId:number, body:string, replyTo?:number, attachmentIds?:number[], type:string, clientId:string, attempts?:number, createdAt?:number, extra?:SendExtra }

// Phase 45 retry queue: failed/offline sends survive a refresh (bounded,
// per-user). View-once and encrypted bodies NEVER persist — they stay
// memory-only, same rule as the instant-paint cache.
export const MAX_PENDING_SENDS = 50
const PENDING_KEY = 'kb_pending_sends_v1'
const RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000]
const inFlightSends = new Set<number>()
const retryTimers = new Map<number, ReturnType<typeof setTimeout>>()

function persistPending(pending: Record<number, PendingSend>) {
  try {
    const uid = instantUid()
    if (!uid) return
    const rows = Object.entries(pending)
      .filter(([, v]) => !v.extra?.view_once && !v.extra?.is_encrypted)
      .slice(-MAX_PENDING_SENDS)
      .map(([tempId, v]) => ({ tempId: Number(tempId), ...v, extra: v.extra ? { ...v.extra, attachments: undefined } : undefined }))
    if (rows.length) localStorage.setItem(PENDING_KEY, JSON.stringify({ uid, rows }))
    else localStorage.removeItem(PENDING_KEY)
  } catch {}
}
function readPersistedPending(): { tempId:number, stash:PendingSend }[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null')
    if (!raw || raw.uid !== instantUid() || !Array.isArray(raw.rows)) return []
    return raw.rows
      .filter((r:any)=> r && typeof r.tempId === 'number' && r.tempId < 0 && typeof r.convId === 'number' && typeof r.clientId === 'string')
      .slice(-MAX_PENDING_SENDS)
      .map((r:any)=> { const { tempId, ...stash } = r; return { tempId, stash } })
  } catch { return [] }
}
/** Network/5xx/429 are worth an automatic retry; other 4xx are answers. */
function retryDelayMs(err:any, attempts:number): number | null {
  const status = err?.response?.status
  if (status != null && status !== 429 && status < 500) return null
  if (attempts > RETRY_DELAYS_MS.length) return null
  if (status === 429) {
    const hdr = Number(err?.response?.headers?.['retry-after'])
    const detail = String(err?.response?.data?.detail || '')
    const m = detail.match(/(\d+)s/)
    const wait = Number.isFinite(hdr) && hdr > 0 ? hdr : m ? parseInt(m[1], 10) : 0
    if (wait > 0) return Math.min(wait * 1000 + 250, 60000)
  }
  return RETRY_DELAYS_MS[attempts - 1]
}

/** Tick order is monotonic: a message must never move backwards
 * (a double-tick must not decay to a single tick on refetch or on a
 * stale full-object update). Every merge path below goes through this. */
const STATUS_RANK: Record<string, number> = { failed: -2, sending: -1, sent: 0, delivered: 1, read: 2 }
function statusRank(s?: string | null): number {
  if (!s) return 0
  return STATUS_RANK[s] ?? 0
}
/** Keep the furthest tick when merging two copies of one message. */
function mergeStatus(oldS?: string | null, newS?: string | null): string | undefined {
  if (newS == null) return oldS ?? undefined
  if (oldS == null) return newS
  return statusRank(newS) >= statusRank(oldS) ? newS : oldS
}

/** Sidebar preview text: mirrors the backend masking rules (ciphertext and
 * burn-once secrets never leak; burned view-once reads "Opened"). */
function previewContentFor(m: Message): string {
  if (m.is_encrypted) return '🔒 Encrypted message'
  if (m.view_once) {
    if (m.viewed_once) return '👁 Opened'
    const me = useAuthStore.getState().user?.id
    if (m.sender_id !== me) return '👁 View-once message'
  }
  return m.content || ''
}


// Phase 44 instant paint: last chat list + recent messages cached locally
// (per-user, sanitized) so reopening paints immediately while the network
// refresh runs behind it. Encrypted/view-once bodies never persist.
const INSTANT_KEY = 'kb_instant_cache_v1'
function instantUid(): number | null {
  try { return JSON.parse(localStorage.getItem('kb_user') || 'null')?.id ?? null } catch { return null }
}
function readInstant(): { conversations: any[]; messages: Record<number, any[]> } {
  try {
    const raw = JSON.parse(localStorage.getItem(INSTANT_KEY) || 'null')
    if (!raw || raw.uid !== instantUid()) return { conversations: [], messages: {} }
    return { conversations: raw.conversations || [], messages: raw.messages || {} }
  } catch { return { conversations: [], messages: {} } }
}
let instantTimer: ReturnType<typeof setTimeout> | null = null
function writeInstant(conversations: any[], messages: Record<number, any[]>) {
  if (instantTimer) clearTimeout(instantTimer)
  instantTimer = setTimeout(() => {
    try {
      const uid = instantUid(); if (!uid) return
      const msgs: Record<number, any[]> = {}
      for (const [cid, list] of Object.entries(messages).slice(-10)) {
        msgs[Number(cid)] = (list as any[]).filter((m) => m.id > 0).slice(-30).map((m) => ({
          ...m,
          content: m.is_encrypted ? '' : m.view_once ? '' : m.content,
          attachments: (m.attachments || []).slice(0, 4),
        }))
      }
      localStorage.setItem(INSTANT_KEY, JSON.stringify({ uid, conversations: conversations.slice(0, 50), messages: msgs }))
    } catch {}
  }, 400)
}
const instantBoot = readInstant()


/* Phase 46: send plain text over the already-authenticated WebSocket —
 * no HTTP request setup / cold connection on the hot path. Protocol:
 *   -> { type:'message.send', conversation_id, client_id, content,
 *        reply_to_id?, message_type:'text', payload:{ ...same fields } }
 *      (flat per spec, payload mirror for the legacy envelope handlers)
 *   <- { type:'message.ack', client_id, message }        (flat or payload)
 *   <- { type:'message.error', client_id, error, retryable }
 * Any doubt (socket down, ~4s ack timeout, socket drop mid-flight,
 * retryable/unsupported error) falls back to the existing HTTP send with
 * the SAME client_id, so server idempotency makes the fallback
 * duplicate-safe. Attachments, view-once, encrypted and passport sends
 * stay on HTTP: they carry upload/sealed/burn-once semantics the WS path
 * does not need to replicate for the speed win. */
export const WS_ACK_TIMEOUT_MS = 4000

export function isWsEligibleSend(stash: PendingSend): boolean {
  return (stash.type || 'text') === 'text'
    && !(stash.attachmentIds && stash.attachmentIds.length)
    && !stash.extra?.view_once
    && !stash.extra?.is_encrypted
    && !stash.extra?.passport
    && stash.extra?.voice_duration == null
}

class WsFallback extends Error {}

/** Resolve with the server message on ack; reject WsFallback when the
 *  caller should retry over HTTP; reject a plain Error (with an
 *  HTTP-like .response when the server gave a status) for a terminal,
 *  non-retryable refusal so the queue marks the bubble failed. */
function wsSendMessage(convId: number, body: Record<string, any>): Promise<Message> {
  return new Promise<Message>((resolve, reject) => {
    let settled = false
    const offs: Array<() => void> = []
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const off of offs) { try { off() } catch {} }
      fn()
    }
    const timer = setTimeout(
      () => finish(() => reject(new WsFallback('ws ack timeout'))),
      WS_ACK_TIMEOUT_MS,
    )
    const matches = (p: any) =>
      p && (p.client_id === body.client_id || p.message?.client_id === body.client_id)
    offs.push(wsService.on('message.ack', (p: any) => {
      if (!matches(p)) return
      const msg = p.message ?? (p.payload?.id ? p.payload : null) ?? p.data ?? (p.id && p.content != null ? p : null)
      if (msg && msg.id > 0) finish(() => resolve(msg as Message))
      else finish(() => reject(new WsFallback('ws ack without message')))
    }))
    offs.push(wsService.on('message.error', (p: any) => {
      if (!matches(p)) return
      const raw = p.error
      const text = typeof raw === 'string' ? raw : raw?.message || raw?.detail || 'Send failed'
      const status = typeof raw === 'object' ? raw?.status ?? raw?.status_code : undefined
      // Retryable, or a server that does not know message.send yet
      // (frontend deployed ahead of backend): HTTP path still works.
      if (p.retryable === true || /unknown|unsupported|not implemented|unrecognized/i.test(text)) {
        finish(() => reject(new WsFallback(text)))
        return
      }
      const err: any = new Error(text)
      // A status lets retryDelayMs classify (429/5xx retry, other 4xx
      // terminal); without one, default to terminal — the server
      // explicitly said non-retryable.
      err.response = { status: status ?? 400, data: { detail: text } }
      finish(() => reject(err))
    }))
    // Socket dropped while waiting: fall back now, not after the timeout.
    offs.push(wsService.on('_close', () => finish(() => reject(new WsFallback('ws closed')))))
    const fields = { conversation_id: convId, ...body }
    let sent = false
    try {
      sent = wsService.send({ type: 'message.send', ...fields, payload: fields }) !== false
    } catch { sent = false }
    if (!sent) finish(() => reject(new WsFallback('ws not open')))
  })
}

/** One send attempt for a stashed optimistic row. Shared by first send,
 * manual retry, backoff timer and reconnect flush. In-flight guard makes
 * concurrent attempts for the same temp id impossible; the stable
 * client_id + server idempotency makes sequential retries duplicate-safe.
 * Retryable failures (offline/5xx/429) reschedule with bounded backoff
 * and keep the clock ('sending') tick; the original error still throws so
 * callers can toast slow-mode etc. Final/non-retryable failure marks the
 * bubble 'failed' for tap-to-retry. */
async function attemptSend(get:any, set:any, tempId:number): Promise<void> {
  const stash: PendingSend | undefined = get().pendingSends[tempId]
  if (!stash || inFlightSends.has(tempId)) return
  inFlightSends.add(tempId)
  const { convId, body, replyTo, attachmentIds, type, clientId, extra } = stash
  get().setMessageStatus(convId, tempId, 'sending')
  try {
    const sendBody = { content: body, reply_to_id: replyTo, attachment_ids: attachmentIds, message_type: type, client_id: clientId, ...(extra?.voice_duration != null ? { voice_duration: extra.voice_duration } : {}), ...(extra?.is_encrypted ? { is_encrypted: true, nonce: extra.nonce } : {}), ...(extra?.view_once ? { view_once: true } : {}), ...(extra?.passport ? { passport: true } : {}) }
    let real: Message | null = null
    // Phase 46 fast path: plain text over the live socket. The optimistic
    // bubble is already on screen; the ack reconciles temp -> server id
    // through the same replaceMessage the HTTP response uses.
    if (isWsEligibleSend(stash) && typeof wsService.isConnected === 'function' && wsService.isConnected()) {
      try {
        real = await wsSendMessage(convId, sendBody)
      } catch (e) {
        if (!(e instanceof WsFallback)) throw e
        // Fall through to HTTP with the same client_id (idempotent).
      }
    }
    if (!real) {
      const res = await msgApi.send(convId, sendBody)
      if (!res.success) throw new Error(res.message || 'Send failed')
      real = res.data
    }
    set((state:any)=> {
      const pending = { ...state.pendingSends }
      delete pending[tempId]
      return { pendingSends: pending }
    })
    persistPending(get().pendingSends)
    get().replaceMessage(tempId, real)
  } catch (e:any) {
    const attempts = (stash.attempts || 0) + 1
    const delay = retryDelayMs(e, attempts)
    if (delay != null && get().pendingSends[tempId]) {
      set((state:any)=> ({ pendingSends: { ...state.pendingSends, [tempId]: { ...stash, attempts } } }))
      persistPending(get().pendingSends)
      // Stay on the clock tick while a retry is scheduled.
      get().setMessageStatus(convId, tempId, 'sending')
      const old = retryTimers.get(tempId)
      if (old) clearTimeout(old)
      retryTimers.set(tempId, setTimeout(()=> {
        retryTimers.delete(tempId)
        attemptSend(get, set, tempId).catch(()=>{})
      }, delay))
    } else {
      get().setMessageStatus(convId, tempId, 'failed')
    }
    throw e
  } finally {
    inFlightSends.delete(tempId)
  }
}

export const useChatStore = create<ChatState>((set, get)=> ({  conversations: instantBoot.conversations,
  currentConversationId: null,
  messages: instantBoot.messages,
  hasMore: {},
  loadingConvs: false,
  loadingMessages: {},
  typingUsers: {},
  onlineUsers: new Set(),
  searchQuery: '',
  persistedRead: {},
  hiddenTick: 0,
  bumpHiddenTick: ()=> set(state=> ({ hiddenTick: state.hiddenTick + 1 })),
  pendingSends: {},
  fetchConversations: async (search)=>{
    const key = 'convs'
    fetchControllers[key]?.abort()
    const ctrl = new AbortController()
    fetchControllers[key] = ctrl
    const seq = (fetchSeq[key] = (fetchSeq[key] || 0) + 1)
    set({loadingConvs:true})
    try {
      const res = await convApi.list(search, undefined, ctrl.signal)
      if (ctrl.signal.aborted || fetchSeq[key] !== seq) return
      if (res.success) { set({conversations: res.data}); writeInstant(res.data, get().messages) }
    } catch (e) {
      if (!isCancel(e)) throw e
    } finally {
      if (fetchSeq[key] === seq) set({loadingConvs:false})
    }
  },
  setCurrent: (id)=>{
    // Snapshot unread BEFORE markRead below zeroes it (divider, Phase 27).
    const conv = id ? get().conversations.find(c=> c.id===id) : undefined
    set({currentConversationId: id, unreadSnapshot: id && conv && (conv.unread_count||0) > 0
      ? { convId: id, count: conv.unread_count, lastReadMessageId: conv.last_read_message_id ?? null }
      : null})
    if (id) {
      const msgs = get().messages[id] || []
      const last = msgs[msgs.length-1]
      if (last) {
        get().markRead(id, last.id)
      }
    }
  },
  fetchMessages: async (convId, before)=>{
    const key = `msgs:${convId}`
    fetchControllers[key]?.abort()
    const ctrl = new AbortController()
    fetchControllers[key] = ctrl
    const seq = (fetchSeq[key] = (fetchSeq[key] || 0) + 1)
    set(state=>({ loadingMessages: { ...state.loadingMessages, [convId]: true } }))
    try {
      const res = await msgApi.list(convId, { before, limit: before ? 50 : 30 }, ctrl.signal)
      if (ctrl.signal.aborted || fetchSeq[key] !== seq) return
      if (res.success) {
        const { messages, has_more } = res.data
        set(state=>{
          const oldById = new Map<number, Message>((state.messages[convId]||[]).map((m:Message)=>[m.id,m] as [number, Message]))
          // Phase 45: optimistic temp rows (sending/failed) are not on the
          // server yet — a refetch (reconnect backfill) must not eat them.
          // Drop only temps whose client_id the server page now carries.
          const serverClientIds = new Set(messages.map((m:Message)=> (m as Message).client_id).filter(Boolean))
          const temps = (state.messages[convId]||[]).filter((m:Message)=> m.id < 0 && !serverClientIds.has((m as Message).client_id))
          const existing = before ? (state.messages[convId]||[]).filter((m:Message)=> m.id > 0) : []
          const merged = before ? [...messages, ...existing] : messages
          // dedupe by id
          const map = new Map<number, Message>(merged.map((m:Message)=>[m.id,m] as [number, Message]))
          let unique = Array.from(map.values()).sort((a:Message,b:Message)=>a.id-b.id)
          // BOUNDED (Wave 4B): retain newest; overlap refetches via before-cursor + dedupe.
          if (unique.length > MAX_MESSAGES_PER_CONV) unique = unique.slice(-MAX_MESSAGES_PER_CONV)
          // Server snapshots can lag the live tick state (status events
          // arrive ahead of the next history fetch) — never move backwards.
          const reconciled = [...unique.map(m=> {
            const old = oldById.get(m.id)
            if (old && old.status !== m.status) return { ...m, status: mergeStatus(old.status, m.status) }
            return m
          }), ...temps]
          return { messages: {...state.messages, [convId]: reconciled }, hasMore: {...state.hasMore, [convId]: has_more } }
        })
        writeInstant(get().conversations, get().messages)
        // First open races setCurrent: the cache was empty so its markRead
        // no-oped — now that history is actually in, mark the newest once.
        if (convId === get().currentConversationId) {
          // Deep-link open: setCurrent ran before the conversation list
          // loaded, so no snapshot yet — capture it now, still before
          // the markRead below. Only on a fresh (non-pagination) load.
          if (!before && get().unreadSnapshot?.convId !== convId) {
            const conv = get().conversations.find(c=> c.id===convId)
            if (conv && (conv.unread_count||0) > 0) {
              set({ unreadSnapshot: { convId, count: conv.unread_count, lastReadMessageId: conv.last_read_message_id ?? null } })
            }
          }
          const list = get().messages[convId] || []
          const newest = list[list.length - 1]
          if (newest && newest.id > 0) get().markRead(convId, newest.id)
        }
      }
    } catch (e) {
      if (!isCancel(e)) throw e
    } finally {
      if (fetchSeq[key] === seq) {
        set(state=>({ loadingMessages: { ...state.loadingMessages, [convId]: false } }))
      }
    }
  },
  sendMessage: async (convId, content, replyTo, attachmentIds, type='text', extra)=>{
    // Optimistic UI: show the message instantly (server round-trips can take
    // seconds on cold production instances), then reconcile with the real row.
    const me = useAuthStore.getState().user
    const tempId = makeTempId()
    const clientId = makeClientId()
    const temp: Message = {
      id: tempId, conversation_id: convId, client_id: clientId,
      sender_id: me?.id ?? null, sender_username: me?.username ?? null,
      sender_display_name: me?.display_name ?? null, sender_avatar: me?.avatar_url ?? null,
      content: extra?.displayContent ?? content, message_type: type, reply_to_id: replyTo ?? null,
      is_deleted: false, is_edited: false,
      created_at: new Date().toISOString(),
      // Attachment preview rides along when the caller has it (upload
      // response) so image/file bubbles render fully before the ack.
      attachments: extra?.attachments ?? [], reactions: [], status: 'sending' as any,
    }
    if (extra?.view_once) (temp as any).view_once = true
    if (extra?.passport) (temp as any).is_passport = true
    get().addOptimistic(temp)
    // Plaintext sends (E2EE removed). Retries reuse the exact same body
    // and client_id; the server stores the key, so a retry after a lost
    // response returns the original row instead of duplicating it.
    const finalExtra: SendExtra =
      extra?.voice_duration != null ? { voice_duration: extra.voice_duration } : {}
    if (extra?.view_once) finalExtra.view_once = true
    if (extra?.passport) finalExtra.passport = true
    if (extra?.displayContent) finalExtra.displayContent = extra.displayContent
    const stash: PendingSend = { convId, body: content, replyTo, attachmentIds, type: type || 'text', clientId, attempts: 0, createdAt: Date.now(), extra: finalExtra }
    set(state=> ({ pendingSends: { ...state.pendingSends, [tempId]: stash } }))
    persistPending(get().pendingSends)
    await attemptSend(get, set, tempId)
  },
  retryMessage: async (tempId)=>{
    // Manual tap-to-retry: cancel any scheduled backoff, fresh budget.
    const timer = retryTimers.get(tempId)
    if (timer) { clearTimeout(timer); retryTimers.delete(tempId) }
    const stash = get().pendingSends[tempId]
    if (!stash) return
    set(state=> ({ pendingSends: { ...state.pendingSends, [tempId]: { ...stash, attempts: 0 } } }))
    await attemptSend(get, set, tempId)
  },
  retryAllFailed: (convId)=>{
    const st = get()
    for (const tempId of Object.keys(st.pendingSends).map(Number)) {
      const s = st.pendingSends[tempId]
      if (!s || (convId != null && s.convId !== convId)) continue
      if (inFlightSends.has(tempId)) continue
      const row = (st.messages[s.convId] || []).find(m=> m.id === tempId)
      if (!row || ((row as any).status !== 'failed' && (row as any).status !== 'sending')) continue
      // Reconnect/online: don't wait out the backoff timer.
      const timer = retryTimers.get(tempId)
      if (timer) { clearTimeout(timer); retryTimers.delete(tempId) }
      attemptSend(get, set, tempId).catch(()=>{})
    }
  },
  restorePendingSends: ()=>{
    // After a refresh/app restart, persisted unsent messages come back as
    // failed bubbles (tap to retry / auto-retry on reconnect) instead of
    // vanishing. Idempotent: rows already tracked are skipped.
    const me = useAuthStore.getState().user
    let restored = 0
    for (const { tempId, stash } of readPersistedPending()) {
      if (get().pendingSends[tempId]) continue
      const temp: Message = {
        id: tempId, conversation_id: stash.convId, client_id: stash.clientId,
        sender_id: me?.id ?? null, sender_username: me?.username ?? null,
        sender_display_name: me?.display_name ?? null, sender_avatar: me?.avatar_url ?? null,
        content: stash.extra?.displayContent ?? stash.body, message_type: stash.type as any,
        reply_to_id: stash.replyTo ?? null, is_deleted: false, is_edited: false,
        created_at: new Date(stash.createdAt || Date.now()).toISOString(),
        attachments: [], reactions: [], status: 'failed' as any,
      }
      if (stash.extra?.passport) (temp as any).is_passport = true
      set(state=> ({ pendingSends: { ...state.pendingSends, [tempId]: stash } }))
      get().addOptimistic(temp)
      restored++
    }
    return restored
  },
  replaceMessage: (tempId, real)=>{
    set(state=>{
      const list = state.messages[real.conversation_id] || []
      // Drop the optimistic placeholder, matched by temp id OR by the
      // stable client_id (covers the case where the WS echo already
      // adopted the temp row and the negative id is gone).
      const rc = (real as Message).client_id
      let at = list.findIndex(m=> m.id === tempId)
      if (at < 0 && rc) at = list.findIndex(m=> (m as Message).client_id === rc)
      const withoutTemp = at >= 0 ? list.filter((_, i)=> i !== at) : [...list]
      const dup = withoutTemp.find(m=> m.id === real.id)
      if (dup) {
        // WS echo won the race: keep its fields, but never lose a newer tick.
        const s = mergeStatus(dup.status, (real as Message).status)
        if (s === dup.status) return { messages: { ...state.messages, [real.conversation_id]: withoutTemp } }
        return { messages: { ...state.messages, [real.conversation_id]: withoutTemp.map(m=> m.id === real.id ? { ...real, status: s } : m) } }
      }
      // Insert where the placeholder was so the bubble never jumps position.
      const row = { ...real }
      const out = at >= 0
        ? [...withoutTemp.slice(0, at), row, ...withoutTemp.slice(at)]
        : [...withoutTemp, row]
      return { messages: { ...state.messages, [real.conversation_id]: out } }
    })
    // refresh the conversation preview with the authoritative message
    // (ciphertext never leaks into previews — bubbles decrypt separately).
    const previewContent = previewContentFor(real)
    set(state=>{
      const convs = state.conversations.map(c=>{
        if (c.id===real.conversation_id) {
          return { ...c, last_message: { id: real.id, content: previewContent, sender_id: real.sender_id, sender_username: real.sender_username, created_at: real.created_at, message_type: real.message_type } as any }
        }
        return c
      })
      return { conversations: convs }
    })
  },
  removeMessage: (convId, msgId)=>{
    set(state=>{
      const list = state.messages[convId] || []
      return { messages: { ...state.messages, [convId]: list.filter(m=> m.id !== msgId) } }
    })
  },
  addMessage: (msg)=>{
    if (msg.id < 0) return
    set(state=>{
      const list = state.messages[msg.conversation_id] || []
      // dedup — but a duplicate can still carry a NEWER tick (HTTP `sent`
      // copy vs WS `delivered` echo), so merge status instead of dropping.
      const idx = list.findIndex(m=>m.id===msg.id)
      if (idx>=0) {
        const cur = list[idx]
        const s = mergeStatus(cur.status, (msg as Message).status)
        if (s === cur.status) return state
        const next = [...list]
        next[idx] = { ...cur, status: s }
        return { messages: {...state.messages, [msg.conversation_id]: next} }
      }
      // Server echo of our own optimistic row (same client_id, WS won the
      // race ahead of the HTTP response): adopt it IN PLACE so the bubble
      // never appears twice and never jumps position.
      const mc = (msg as Message).client_id
      if (mc) {
        const ti = list.findIndex(m=> m.id < 0 && (m as Message).client_id === mc)
        if (ti>=0) {
          const cur = list[ti]
          const s = mergeStatus(cur.status, (msg as Message).status) ?? (msg as Message).status
          const next = [...list]
          next[ti] = { ...msg, status: s }
          return { messages: {...state.messages, [msg.conversation_id]: next} }
        }
      }
      return { messages: {...state.messages, [msg.conversation_id]: trimMessages([...list, msg])} }
    })
    // Message from a conversation we don't list yet (e.g. a new contact
    // messaged us first) — pull the conversation list so it appears.
    if (!get().conversations.some(c=> c.id === msg.conversation_id)) {
      get().fetchConversations().catch(()=>{})
    }
    // update conversation last_message preview (masked for E2EE, same rule
    // as the backend list endpoint). Game moves stay invisible: pretty
    // preview, no unread bump — the live board is the whole UI.
    const isGameMove = isGameMoveMsg((msg as any).content)
    const livePreview = isGameMove ? '🎮 Game move' : previewContentFor(msg)
    set(state=>{
      const convs = state.conversations.map(c=>{
        if (c.id===msg.conversation_id) {
          return { ...c, last_message: { id: msg.id, content: livePreview, sender_id: msg.sender_id, sender_username: msg.sender_username, created_at: msg.created_at, message_type: msg.message_type } as any,
            // if not current, increment unread (game moves never bump)
            unread_count: state.currentConversationId===msg.conversation_id ? 0 : (c.unread_count||0) + (isGameMove ? 0 : 1)
          }
        }
        return c
      })
      // sort by last_message time
      convs.sort((a,b)=>{
        const at = a.last_message?.created_at || a.updated_at || ''
        const bt = b.last_message?.created_at || b.updated_at || ''
        return bt.localeCompare(at)
      })
      return { conversations: convs }
    })
    // if message is in current conv, auto mark read (never for optimistic
    // placeholders — negative temp ids would corrupt the read cursor; never
    // for our own sends — the server excludes them from unread already, so
    // the extra HTTP POST only adds latency).
    const cur = get().currentConversationId
    const meId = useAuthStore.getState().user?.id
    if (cur===msg.conversation_id && msg.id > 0 && msg.sender_id !== meId) {
      get().markRead(cur, msg.id)
    }
  },
  addOptimistic: (msg)=>{
    // Same insert as addMessage but WITHOUT the negative-id guard — the
    // sendMessage placeholder (id = -Date.now()) must actually render.
    // Reconciliation (replaceMessage on HTTP response) removes it.
    set(state=>{
      const list = state.messages[msg.conversation_id] || []
      // dedup
      if (list.some(m=>m.id===msg.id)) return state
      return { messages: {...state.messages, [msg.conversation_id]: trimMessages([...list, msg])} }
    })
    // Phase 45: sidebar preview moves instantly too, not on ack.
    const previewContent = previewContentFor(msg)
    set(state=>{
      const convs = state.conversations.map(c=> c.id===msg.conversation_id
        ? { ...c, last_message: { id: msg.id, content: previewContent, sender_id: msg.sender_id, sender_username: msg.sender_username, created_at: msg.created_at, message_type: msg.message_type } as any }
        : c)
      convs.sort((a,b)=> (b.last_message?.created_at || b.updated_at || '').localeCompare(a.last_message?.created_at || a.updated_at || ''))
      return { conversations: convs }
    })
  },
  updateMessage: (msg)=>{
    set(state=>{
      const list = state.messages[msg.conversation_id] || []
      // Full-object updates (edit/pin/server echo) may carry a stale tick —
      // merge so ticks only ever move forward.
      return { messages: {...state.messages, [msg.conversation_id]: list.map(m=> m.id===msg.id? { ...msg, status: mergeStatus(m.status, (msg as Message).status) } : m)} }
    })
  },
  deleteMessagePlaceholder: (payload)=>{
    set(state=>{
      const cid = payload.conversation_id
      const list = state.messages[cid]||[]
      return { messages: {...state.messages, [cid]: list.map(m=> m.id===payload.id? {...m, content:'Message deleted', is_deleted:true} : m)} }
    })
  },
  editMessage: async (id, content)=>{
    // Optimistic content swap with rollback — the server round-trip (and its
    // fan-out) no longer gates the UI.
    let prev: Message | undefined
    for (const msgs of Object.values(get().messages)) {
      const found = (msgs as Message[]).find(m=> m.id === id)
      if (found) { prev = found; break }
    }
    if (prev) get().updateMessage({ ...prev, content, is_edited: true })
    try {
      const res = await msgApi.edit(id, content)
      if (res.success) get().updateMessage(res.data)
      else if (prev) get().updateMessage(prev)
    } catch {
      if (prev) get().updateMessage(prev)
    }
  },
  deleteMessage: async (id)=>{
    const res = await msgApi.delete(id)
    if (res.success) {
      // will be handled via ws, but also optimistic
      // find conv
      const allMsgs = Object.values(get().messages).flat()
      const msg = allMsgs.find(m=>m.id===id)
      if (msg) get().deleteMessagePlaceholder({id, conversation_id: msg.conversation_id})
    }
  },
  react: async (mid, emoji)=>{
    // Optimistic add with rollback; the authoritative WS event dedups.
    const me = useAuthStore.getState().user?.id
    const apply = (add: boolean) => set(state=>{
      const messages: Record<number, Message[]> = { ...state.messages }
      let changed = false
      for (const cid of Object.keys(messages)) {
        const list = messages[Number(cid)]
        const idx = list.findIndex(m=> m.id === mid)
        if (idx < 0) continue
        const msg = list[idx]
        const curReactions = msg.reactions || []
        if (add) {
          if (curReactions.some(r=> r.user_id === me && r.emoji === emoji)) continue
          const next = [...list]
          next[idx] = { ...msg, reactions: [...curReactions, { id: -Date.now(), user_id: me as number, emoji }] }
          messages[Number(cid)] = next
          changed = true
        } else {
          const next = [...list]
          next[idx] = { ...msg, reactions: curReactions.filter(r=> !(r.user_id === me && r.emoji === emoji)) }
          messages[Number(cid)] = next
          changed = true
        }
      }
      if (!changed) return state
      return { messages }
    })
    apply(true)
    try { await msgApi.react(mid, emoji) } catch { apply(false) }
  },
  setTyping: (convId, userId, isTyping)=>{
    set(state=>{
      const setForConv = new Set(state.typingUsers[convId] || [])
      if (isTyping) setForConv.add(userId)
      else setForConv.delete(userId)
      return { typingUsers: {...state.typingUsers, [convId]: setForConv } }
    })
  },
  setOnline: (userId, isOnline)=>{
    set(state=>{
      const s = new Set(state.onlineUsers)
      if (isOnline) s.add(userId)
      else s.delete(userId)
      // also update conversations members
      const convs = state.conversations.map(c=>{
        let changed=false
        const members=(c.members || []).map(m=>{
          if (m.user_id===userId && m.is_online!==isOnline) {changed=true; return {...m, is_online:isOnline}}
          return m
        })
        return changed? {...c, members} : c
      })
      return { onlineUsers: s, conversations: convs }
    })
  },
  searchMessages: async (q, convId)=>{
    const res = await msgApi.search(q, convId)
    if (res.success) return res.data
    return []
  },
  pendingJump: null,
  unreadSnapshot: null,
  clearPendingJump: ()=> set({ pendingJump: null }),
  jumpToMessageId: async (cid, mid)=>{
    // Exact jump reusing the normal history path: fetch the page ending at
    // the target (before is exclusive), so the message is in the list, then
    // hand off to ChatView for scroll+flash via pendingJump. If the target
    // is cleared/deleted server-side it won't be there — still open the
    // conversation (found=false) rather than stranding the user.
    const myJump = ++jumpSeq
    get().setCurrent(cid)
    let failed = false
    try {
      await get().fetchMessages(cid, mid + 1)
    } catch { failed = true /* fall through to plain open */ }
    // Stale jump (a newer jumpToMessageId started since): never overwrite
    // its pendingJump — last-initiated wins, not last-completed.
    if (myJump !== jumpSeq) return false
    // The conversation may be unknown locally (deleted, or simply not in
    // the loaded list): refresh once so a valid-but-unlisted conversation
    // still opens and jumps instead of stranding on a spinner.
    if (!get().conversations.some((c:Conversation)=> c.id === cid)) {
      try { await get().fetchConversations() } catch { /* keep stale list */ }
    }
    if (myJump !== jumpSeq) return false
    const list = get().messages[cid] || []
    const found = list.some((m:Message)=> m.id === mid)
    if (!get().conversations.some((c:Conversation)=> c.id === cid)) {
      // Unknown conversation and (failed load or missing target): reset to
      // the welcome/list view rather than an infinite "Loading" spinner.
      // A known conversation with a missing target keeps the honest
      // conversation-open fallback below.
      if (failed || !found) {
        get().setCurrent(null)
        return false
      }
    }
    set({ pendingJump: { cid, mid, found } })
    return found
  },
  markRead: (convId, lastId)=>{
    if (!convId || !(lastId > 0)) return
    set(state=>{
      const convs = state.conversations.map(c=> c.id===convId? {...c, unread_count:0, last_read_message_id: Math.max(c.last_read_message_id||0, lastId)}: c)
      return { conversations: convs }
    })
    // Read receipts off: clear the badge locally only, never tell the
    // server (no blue ticks for others). Delivery acks are unaffected.
    try {
      if (useSettingsStore.getState().read_receipts === false) return
    } catch {}
    wsService.markRead(convId, lastId)
    // Durable persist: the WS event is fire-and-forget and vanishes when
    // the socket is down; without this the next fetchConversations
    // resurrects the badge (survives refresh/reconnect only via server).
    // One request per cursor advance — per-message acks don't spam.
    if (lastId <= (get().persistedRead[convId] || 0)) return
    set(state=> ({ persistedRead: { ...state.persistedRead, [convId]: lastId } }))
    convApi.markRead(convId, lastId).catch(()=>{
      // Persist failed: allow a later mark to retry it.
      const cur = get().persistedRead[convId]
      if (cur === lastId) {
        const next = { ...get().persistedRead }
        delete next[convId]
        set({ persistedRead: next })
      }
    })
  },
  setMessageStatus: (convId, msgId, status)=>{
    if (!(status in STATUS_RANK)) return
    set(state=>{
      const list = state.messages[convId] || []
      let changed = false
      const next = list.map(m=>{
        if (m.id !== msgId) return m
        // 'failed' is a terminal display state set only by the send path —
        // it always applies; ticks still only move forward otherwise.
        if (status === 'failed' || statusRank(status) > statusRank(m.status || 'sent')) { changed = true; return { ...m, status } }
        return m
      })
      if (!changed) return state
      return { messages: { ...state.messages, [convId]: next } }
    })
  },
}))

// setup ws listeners - call once
let initialized = false
export function initChatWS() {
  if (initialized) return
  initialized=true
  // Reconnect backfill: the server keeps no per-device queue, so anything
  // that arrived while the socket was down was never delivered — refresh on
  // every (re)connect instead of waiting for a manual refresh.
  try {
    window.addEventListener('online', ()=> {
      const st = useChatStore.getState()
      st.restorePendingSends()
      st.retryAllFailed()
    })
  } catch {}
  wsService.on('_open', ()=>{
    const st = useChatStore.getState()
    st.restorePendingSends()
    st.fetchConversations().catch(()=>{})
    const cur = st.currentConversationId
    if (cur) st.fetchMessages(cur).catch(()=>{})
    // Anything that failed while offline goes out now, oldest first.
    st.retryAllFailed()
  })
  wsService.on('message.new', (payload)=>{
    // payload is Message
    const msg = payload as Message
    useChatStore.getState().addMessage(msg)
    try {
      const me = useAuthStore.getState().user?.id
      // Away auto-reply (per-chat, local-only): first incoming message per
      // hour gets the configured reply via the normal send path. Skips own
      // messages and game markers; the hourly cap is the ping-pong guard.
      if (
        me != null && msg.sender_id !== me && msg.id > 0 &&
        !msg.is_deleted && !isGameMoveMsg((msg as any).content) &&
        shouldAutoReply(msg.conversation_id)
      ) {
        const cfg = getAutoReply(msg.conversation_id)
        markAutoReplied(msg.conversation_id)
        useChatStore.getState()
          .sendMessage(msg.conversation_id, cfg.text)
          .catch(() => {})
      }
    } catch {}
    // Device-arrival ack: message reached us -> sender upgrades to double tick.
    // Fire-and-forget; the server also backfills on history fetch.
    try {
      const me = useAuthStore.getState().user?.id
      if (me != null && msg.sender_id !== me) {
        msgApi.delivered(msg.id).catch(()=>{})
      }
    } catch {}
    // notify if not focused (honors the in-app notification prefs)
    if (document.hidden || useChatStore.getState().currentConversationId !== msg.conversation_id) {
      void (async () => { try {
        const prefs = useSettingsStore.getState()
        // Own messages (e.g. sent from another device) never notify.
        const me = useAuthStore.getState().user?.id
        if (me != null && msg.sender_id === me) return
        // Phase 26: same category/quiet-hours rules as offline push.
        const conv = useChatStore.getState().conversations.find((c: any) => c.id === msg.conversation_id)
        const myName = (useAuthStore.getState().user as any)?.username
        const text0 = typeof (msg as any).content === 'string' ? (msg as any).content : ''
        const category = conv?.is_group
          ? (myName && text0.toLowerCase().includes(`@${String(myName).toLowerCase()}`) ? 'mention' : 'group')
          : 'message'
        const { categoryAllowed } = await import('../utils/quietHours').catch(() => ({ categoryAllowed: null as any }))
        if (categoryAllowed ? !categoryAllowed(prefs as any, category) : (prefs.is_muted || !prefs.message_notifications)) return
        if (prefs.sound_enabled || prefs.vibrate_enabled) {
          import('../utils/push').then(m => {
            if (prefs.sound_enabled) m.playPing((prefs as any).sound_tone)
            if (prefs.vibrate_enabled) m.vibrateNewMessage()
          }).catch(() => {})
        }
        if (prefs.desktop_notifications
            && 'Notification' in window && Notification.permission==='granted') {
          const name = (payload as any).sender_display_name || 'someone'
          const text = typeof (msg as any).content === 'string' ? (msg as any).content : ''
          const body = prefs.notification_previews && text
            ? `${name}: ${text.slice(0, 120)}`
            : 'New message'
          new Notification('Kronizen', { body })
        }
      } catch {} })()
    }
  })
  wsService.on('message.updated', (p)=> useChatStore.getState().updateMessage(p as Message))
  wsService.on('message.deleted', (p)=> useChatStore.getState().deleteMessagePlaceholder(p))
  wsService.on('reaction.added', (p)=>{
    // need to update message reactions - fetch messages again or optimistically add
    const state = useChatStore.getState()
    const mid = p.message_id
    // find message
    for (const [cid, msgs] of Object.entries(state.messages)) {
      const idx = msgs.findIndex(m=>m.id===mid)
      if (idx>=0) {
        const msg = msgs[idx]
        const cur = msg.reactions || []
        if (!cur.some(r=> r.user_id===p.user_id && r.emoji===p.emoji)) {
          const updated = {...msg, reactions: [...cur, {id:p.id, user_id:p.user_id, emoji:p.emoji}]}
          useChatStore.getState().updateMessage(updated as any)
        }
      }
    }
  })
  wsService.on('reaction.removed', (p)=>{
    const state= useChatStore.getState()
    for (const msgs of Object.values(state.messages)) {
      const target=msgs.find(m=>m.id===p.message_id)
      if (target) {
        const updated={...target, reactions: (target.reactions || []).filter(r=> !(r.user_id===p.user_id && r.emoji===p.emoji))}
        useChatStore.getState().updateMessage(updated as any)
      }
    }
  })
  wsService.on('typing.start', (p)=> useChatStore.getState().setTyping(p.conversation_id, p.user_id, true))
  wsService.on('typing.stop', (p)=> useChatStore.getState().setTyping(p.conversation_id, p.user_id, false))
  wsService.on('presence.online', (p)=> useChatStore.getState().setOnline(p.user_id, true))
  wsService.on('presence.offline', (p)=> useChatStore.getState().setOnline(p.user_id, false))
  wsService.on('message.read', (p)=>{
    // Legacy event kept for compatibility; authoritative upgrades arrive
    // via message.status. Upgrade optimistically for 1-1 chats only when
    // the payload targets our own message.
    try {
      const me = useAuthStore.getState().user?.id
      const st = useChatStore.getState()
      const list = st.messages[p.conversation_id] || []
      const target = list.find(m=> m.id === p.message_id)
      if (target && target.sender_id === me && p.user_id !== me) {
        // Only trust it outright in 1-1 chats; group quorums come via status.
        const conv = st.conversations.find(c=> c.id === p.conversation_id)
        if (conv && !conv.is_group) st.setMessageStatus(p.conversation_id, p.message_id, 'read')
      }
    } catch {}
  })
  wsService.on('message.status', (p)=>{
    // Authoritative tick upgrade from the server (quorum-aware for groups).
    if (p && p.message_id && p.conversation_id && p.status) {
      useChatStore.getState().setMessageStatus(p.conversation_id, p.message_id, p.status)
    }
  })
}
