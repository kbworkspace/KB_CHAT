/**
 * Phase 11 — Kronizen AI shared helpers.
 *
 * Pure, testable logic for the /ai page and the in-chat assistant panel:
 * per-user conversation storage, history normalization/grouping, composer
 * limits, attachment safety, and honest status/error wording. Backend
 * truth: the agent chat is persisted server-side per user
 * (GET/DELETE /api/ai/agent/conversations), image prompts cap at 2000
 * chars server-side, and there is no rate-limit or regenerate endpoint.
 */

export type AiMode = 'chat' | 'image' | 'search'

/** Composer caps. Image matches the backend 2000-char prompt limit. */
export const AI_LIMITS: Record<AiMode, number> = {
  chat: 4000,
  image: 2000,
  search: 4000,
}

export const AI_ATTACH_MAX_BYTES = 5 * 1024 * 1024

/** Suggested prompts that the help-guide / live model can actually answer. */
export const AI_SUGGESTED_PROMPTS = [
  'How do I create a group?',
  'How do video calls work?',
  'How do I mute notifications?',
  'How do polls work?',
  'How do I change my profile?',
  'Keyboard shortcuts',
] as const

/**
 * Conversation id storage is per user. The legacy global key could point
 * one account at another account's thread id on a shared device (the
 * server still scopes by owner, but the client must not carry it over).
 */
export function agentConvKey(userId: string | number | null | undefined): string | null {
  if (userId == null || userId === '') return null
  return `kb_agent_conv_id_${userId}`
}

export const LEGACY_AGENT_CONV_KEY = 'kb_agent_conv_id'

export function readAgentConvId(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  userId: string | number | null | undefined,
): number | null {
  const key = agentConvKey(userId)
  if (!key) return null
  try {
    const raw = storage.getItem(key)
    const n = raw ? parseInt(raw, 10) : NaN
    if (Number.isFinite(n)) return n
    // One-time migration of the legacy global key into this user's slot,
    // then remove the global copy so it cannot leak to the next account.
    const legacy = storage.getItem(LEGACY_AGENT_CONV_KEY)
    const ln = legacy ? parseInt(legacy, 10) : NaN
    if (Number.isFinite(ln)) {
      storage.setItem(key, String(ln))
      storage.removeItem(LEGACY_AGENT_CONV_KEY)
      return ln
    }
  } catch {
    /* storage unavailable */
  }
  return null
}

export interface AiHistoryMessage {
  role: 'user' | 'assistant'
  content: string
  timestamp: Date
}

/** Normalize server/local history rows; drop anything malformed. */
export function normalizeAiMessages(rows: unknown): AiHistoryMessage[] {
  if (!Array.isArray(rows)) return []
  const out: AiHistoryMessage[] = []
  for (const r of rows as any[]) {
    if (!r || (r.role !== 'user' && r.role !== 'assistant')) continue
    if (typeof r.content !== 'string') continue
    const rawDate = r.created_at ?? r.timestamp
    const d = rawDate ? new Date(rawDate) : new Date()
    out.push({
      role: r.role,
      content: r.content,
      timestamp: Number.isNaN(d.getTime()) ? new Date() : d,
    })
  }
  return out
}

export interface AiConversationSummary {
  id: number
  title: string
  messageCount: number
  updatedAt: Date | null
  pinned?: boolean
}

export function normalizeAiConversations(rows: unknown): AiConversationSummary[] {
  if (!Array.isArray(rows)) return []
  const seen = new Set<number>()
  const out: AiConversationSummary[] = []
  for (const r of rows as any[]) {
    const id = typeof r?.id === 'number' ? r.id : Number(r?.id)
    if (!Number.isFinite(id) || seen.has(id)) continue
    seen.add(id)
    const rawDate = r.updated_at ?? r.created_at
    const d = rawDate ? new Date(rawDate) : null
    out.push({
      id,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim() : 'Untitled chat',
      messageCount: typeof r.message_count === 'number' ? r.message_count : 0,
      updatedAt: d && !Number.isNaN(d.getTime()) ? d : null,
      pinned: !!r.pinned,
    })
  }
  return sortAiConversations(out)
}

export type AiDayGroup = 'Today' | 'Yesterday' | 'Earlier'

export function aiDayGroup(date: Date | null, now = new Date()): AiDayGroup {
  if (!date) return 'Earlier'
  const startOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOf(now) - startOf(date)) / 86_400_000)
  if (diffDays <= 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  return 'Earlier'
}

export function groupAiConversations(
  list: AiConversationSummary[],
  now = new Date(),
): { label: AiDayGroup; items: AiConversationSummary[] }[] {
  const order: AiDayGroup[] = ['Today', 'Yesterday', 'Earlier']
  return order
    .map((label) => ({ label, items: list.filter((c) => aiDayGroup(c.updatedAt, now) === label) }))
    .filter((g) => g.items.length > 0)
}

/**
 * Client-side history search over already-loaded conversations only.
 * Matches titles case-insensitively; an empty query returns everything.
 * No extra request is made and no server search is implied.
 */
export function filterAiConversations(
  list: AiConversationSummary[],
  query: string,
): AiConversationSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return list
  return list.filter((c) => c.title.toLowerCase().includes(q))
}

const SECRET_FILE_RE =
  /(^|[._-])(env|secret|secrets|credential|credentials|password|passwd|token|apikey|api-key|private[-_]?key)([._-]|$)/i
const SECRET_EXT_RE = /\.(pem|key|p12|pfx|keystore|jks)$/i

/**
 * Attachment guard: size cap plus a hard stop on secret-looking files.
 * File contents are sent to the configured AI provider for analysis, so
 * .env / key / credential files must never be attachable.
 */
export function validateAiAttachment(
  file: { name: string; size: number },
): { ok: true } | { ok: false; reason: string } {
  if (file.size > AI_ATTACH_MAX_BYTES) {
    return { ok: false, reason: 'That file is over 5 MB — attach something smaller.' }
  }
  const base = file.name.split(/[\\/]/).pop() || file.name
  if (base.startsWith('.env') || SECRET_FILE_RE.test(base) || SECRET_EXT_RE.test(base)) {
    return {
      ok: false,
      reason: 'That looks like a secret or credential file. File contents are sent for AI analysis, so it cannot be attached.',
    }
  }
  return { ok: true }
}

export function isAudioFile(file: { name: string; type?: string }): boolean {
  return (
    (file.type || '').startsWith('audio/') ||
    /\.(mp3|wav|ogg|m4a|webm|opus)$/i.test(file.name)
  )
}

/** Honest status wording from GET /api/ai/status (never invent a model). */
export function aiStatusLabel(
  status: { live: boolean; provider?: string; model?: string } | null,
): { pill: string; detail: string } {
  if (!status) return { pill: 'Checking…', detail: 'Checking what answers AI questions right now.' }
  if (status.live) {
    return {
      pill: 'Live AI',
      detail: status.model
        ? `Answered by ${status.model}. Chats are saved to your account.`
        : 'Answered by the configured AI model. Chats are saved to your account.',
    }
  }
  return {
    pill: 'Help-guide mode',
    detail: 'No cloud model is configured, so answers come from the built-in Kronizen help guide. Chats are saved to your account.',
  }
}

/** Plain-word error mapping; the backend has no AI rate-limit response. */
export function aiErrorMessage(error: any, fallback = 'Something went wrong. Please try again.'): string {
  const status = error?.response?.status
  if (status === 429) return 'Too many requests right now — wait a moment and try again.'
  if (status === 401 || status === 403) return 'Your session may have expired. Sign in again, then retry.'
  if (error?.code === 'ERR_NETWORK' || error?.message === 'Network Error') {
    return 'You appear to be offline. Check your connection and try again.'
  }
  const detail = error?.response?.data?.detail
  if (typeof detail === 'string' && detail.trim() && detail.length <= 160) return detail.trim()
  return fallback
}

/** Phase 20 — prompt library categories for the empty state. Every
 * prompt is answerable by the help guide or a live model; image/search
 * prompts switch mode instead of pretending chat can do them. */
export interface AiPromptCategory {
  label: string
  prompts: { text: string; mode: AiMode }[]
}

export const AI_PROMPT_LIBRARY: AiPromptCategory[] = [
  {
    label: 'Kronizen help',
    prompts: [
      { text: 'How do I create a group?', mode: 'chat' },
      { text: 'How do video calls work?', mode: 'chat' },
      { text: 'How do I mute notifications?', mode: 'chat' },
      { text: 'Keyboard shortcuts', mode: 'chat' },
    ],
  },
  {
    label: 'Write & learn',
    prompts: [
      { text: 'Write a polite leave message for my manager', mode: 'chat' },
      { text: 'Explain photosynthesis in simple words', mode: 'chat' },
      { text: 'Give me 5 ideas for a small online business', mode: 'chat' },
      { text: 'Translate "thank you, see you tomorrow" to Tamil', mode: 'chat' },
    ],
  },
  {
    label: 'Create & search',
    prompts: [
      { text: 'An origami bird flying over a calm sea at sunrise', mode: 'image' },
      { text: 'A cozy reading corner with warm light, illustration', mode: 'image' },
      { text: 'meeting', mode: 'search' },
      { text: 'birthday', mode: 'search' },
    ],
  },
]

/**
 * Follow-up chips derived from the last answer (client-side only — no
 * extra model call, no invented context). Tamil chip only when the
 * answer is not already mostly Tamil script.
 */
export function aiFollowUps(lastAnswer: string): string[] {
  const text = (lastAnswer || '').trim()
  if (!text) return []
  const out = ['Explain that more simply', 'Give me an example']
  if (text.length > 600) out.push('Summarize that in 3 lines')
  else out.push('Tell me more')
  const tamilChars = (text.match(/[\u0B80-\u0BFF]/g) || []).length
  if (tamilChars < text.length * 0.2) out.push('Say that in Tamil')
  return out.slice(0, 4)
}

/** Export a chat as portable Markdown (download/share). */
export function aiChatToMarkdown(
  title: string,
  messages: { role: string; content: string; timestamp?: Date }[],
): string {
  const lines = [`# ${title || 'Kronizen AI chat'}`, '']
  for (const m of messages) {
    if (!m.content?.trim()) continue
    lines.push(m.role === 'user' ? '## You' : '## Kronizen AI', '', m.content.trim(), '')
  }
  lines.push('---', 'Exported from Kronizen AI')
  return lines.join('\n')
}

/** Pinned chats first, then newest — mirrors the server ordering so a
 * pin toggle feels instant without a refetch. */
export function sortAiConversations<T extends AiConversationSummary>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const pin = Number(!!b.pinned) - Number(!!a.pinned)
    if (pin) return pin
    return (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0)
  })
}
