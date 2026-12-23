export type CallType = 'voice' | 'video'
export type CallDirection = 'incoming' | 'outgoing'
export type CallOutcome = 'answered' | 'missed' | 'declined' | 'no-answer' | 'ongoing' | 'unknown'

export interface CallHistoryItem {
  id: number
  caller_id: number | null
  callee_id: number | null
  caller_display?: string | null
  callee_display?: string | null
  caller_username?: string | null
  callee_username?: string | null
  call_type?: string | null
  status?: string | null
  started_at?: string | null
  ended_at?: string | null
  duration_seconds?: number | null
  conversation_id?: number | null
}

export interface NormalizedCall {
  id: number
  peerId: number | null
  peerName: string
  peerUsername: string | null
  conversationId: number | null
  type: CallType
  direction: CallDirection
  outcome: CallOutcome
  startedAt: Date | null
  durationSeconds: number
  title: string
  detail: string
  missed: boolean
}

const cleanName = (value?: string | null) => {
  const name = value?.trim()
  return name && name.toLowerCase() !== 'unknown' ? name : null
}

export function callOutcome(status: string | null | undefined, direction: CallDirection): CallOutcome {
  switch ((status || '').toLowerCase()) {
    case 'missed':
      return direction === 'incoming' ? 'missed' : 'no-answer'
    case 'rejected':
    case 'declined':
      return 'declined'
    case 'ongoing':
    case 'ringing':
    case 'accepted':
      return 'ongoing'
    case 'ended':
    case 'completed':
      return 'answered'
    default:
      return 'unknown'
  }
}

export function formatCallDuration(totalSeconds: number | null | undefined): string {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0))
  if (seconds < 60) return `${seconds} sec`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (minutes < 60) return rest ? `${minutes} min ${rest} sec` : `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return restMinutes ? `${hours} hr ${restMinutes} min` : `${hours} hr`
}

export function formatElapsed(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds || 0))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(rest).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

function outcomeLabel(outcome: CallOutcome, direction: CallDirection): string {
  if (outcome === 'missed') return 'Missed'
  if (outcome === 'no-answer') return 'No answer'
  if (outcome === 'declined') return direction === 'incoming' ? 'Declined by you' : 'Declined'
  if (outcome === 'ongoing') return 'In progress'
  if (outcome === 'answered') return direction === 'incoming' ? 'Incoming' : 'Outgoing'
  return direction === 'incoming' ? 'Incoming' : 'Outgoing'
}

export function normalizeCall(call: CallHistoryItem, meId: number | null | undefined): NormalizedCall {
  const outgoing = meId != null && call.caller_id === meId
  const direction: CallDirection = outgoing ? 'outgoing' : 'incoming'
  const peerId = outgoing ? call.callee_id : call.caller_id
  const peerName =
    cleanName(outgoing ? call.callee_display : call.caller_display) ||
    cleanName(outgoing ? call.callee_username : call.caller_username) ||
    'Unknown caller'
  const peerUsername = cleanName(outgoing ? call.callee_username : call.caller_username)
  const type: CallType = call.call_type === 'video' ? 'video' : 'voice'
  const outcome = callOutcome(call.status, direction)
  const startedAt = call.started_at ? new Date(call.started_at) : null
  const validStartedAt = startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt : null
  const durationSeconds = Math.max(0, Math.floor(call.duration_seconds || 0))
  const label = outcomeLabel(outcome, direction)
  const kind = type === 'video' ? 'video' : 'voice'
  const detailParts = [label, `${kind} call`]
  if (outcome === 'answered' && durationSeconds > 0) detailParts.push(formatCallDuration(durationSeconds))
  return {
    id: call.id,
    peerId: peerId ?? null,
    peerName,
    peerUsername,
    conversationId: call.conversation_id ?? null,
    type,
    direction,
    outcome,
    startedAt: validStartedAt,
    durationSeconds,
    title: peerName,
    detail: detailParts.join(' · '),
    missed: outcome === 'missed',
  }
}

export function normalizeCalls(calls: CallHistoryItem[], meId: number | null | undefined): NormalizedCall[] {
  return calls
    .map((call) => normalizeCall(call, meId))
    .sort((a, b) => {
      const byTime = (b.startedAt?.getTime() || 0) - (a.startedAt?.getTime() || 0)
      // Deterministic tie-break: equal/missing timestamps must not reorder
      // between panel opens and make a Call again person appear/disappear.
      return byTime || b.id - a.id
    })
}

export function callDayLabel(date: Date | null, now = new Date()): string {
  if (!date) return 'Earlier'
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000)
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  if (diffDays > 1 && diffDays < 7) return date.toLocaleDateString(undefined, { weekday: 'long' })
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
}

export function groupCallsByDay(calls: NormalizedCall[], now = new Date()): { label: string; calls: NormalizedCall[] }[] {
  const groups: { label: string; calls: NormalizedCall[] }[] = []
  for (const call of calls) {
    const label = callDayLabel(call.startedAt, now)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.calls.push(call)
    else groups.push({ label, calls: [call] })
  }
  return groups
}

export interface CallPersonHint {
  peerId: number
  peerName: string
  peerUsername?: string | null
  conversationId?: number | null
}

/**
 * Latest call per person, deterministically. Conversation people are used
 * only as identity hints: a legacy/history row with a missing peer id or an
 * "Unknown" display name is matched by conversation, username, or exact
 * name so the same valid person is not split into two identities (and then
 * lost to dedupe/limit) between loads.
 */
export function recentCallPeople(
  calls: NormalizedCall[],
  limit = 8,
  peopleHints: CallPersonHint[] = [],
): NormalizedCall[] {
  const byConversation = new Map<number, CallPersonHint>()
  const byUsername = new Map<string, CallPersonHint>()
  const byName = new Map<string, CallPersonHint>()
  for (const hint of peopleHints) {
    if (hint.conversationId != null) byConversation.set(hint.conversationId, hint)
    if (hint.peerUsername) byUsername.set(hint.peerUsername.toLowerCase(), hint)
    if (hint.peerName) byName.set(hint.peerName.trim().toLowerCase(), hint)
  }

  const seen = new Set<string>()
  const people: NormalizedCall[] = []
  const ordered = [...calls].sort((a, b) => {
    const byTime = (b.startedAt?.getTime() || 0) - (a.startedAt?.getTime() || 0)
    return byTime || b.id - a.id
  })
  for (const call of ordered) {
    const hint =
      (call.conversationId != null ? byConversation.get(call.conversationId) : undefined) ||
      (call.peerUsername ? byUsername.get(call.peerUsername.toLowerCase()) : undefined) ||
      byName.get(call.peerName.trim().toLowerCase())
    const peerId = call.peerId ?? hint?.peerId ?? null
    const peerName =
      call.peerName && call.peerName !== 'Unknown caller' ? call.peerName : hint?.peerName || call.peerName
    const peerUsername = call.peerUsername || hint?.peerUsername || null
    const key =
      peerId != null
        ? `id:${peerId}`
        : peerUsername
          ? `username:${peerUsername.toLowerCase()}`
          : `name:${peerName.trim().toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    people.push({
      ...call,
      peerId,
      peerName,
      peerUsername,
      conversationId: call.conversationId ?? hint?.conversationId ?? null,
      title: peerName,
    })
    if (people.length >= limit) break
  }
  return people
}

export type CallPhase = 'incoming' | 'calling' | 'connecting' | 'connected' | 'reconnecting' | 'ended'

export function callPhaseLabel(phase: CallPhase, type: CallType): string {
  const kind = type === 'video' ? 'Video' : 'Voice'
  switch (phase) {
    case 'incoming':
      return `Incoming ${kind.toLowerCase()} call`
    case 'calling':
      return 'Calling…'
    case 'connecting':
      return 'Connecting…'
    case 'connected':
      return `${kind} call`
    case 'reconnecting':
      return 'Connection lost — trying to reconnect…'
    case 'ended':
      return 'Call ended'
  }
}

export function groupGridClass(total: number): string {
  if (total <= 1) return 'calls-grid calls-grid-one'
  if (total === 2) return 'calls-grid calls-grid-two'
  if (total <= 4) return 'calls-grid calls-grid-four'
  if (total <= 6) return 'calls-grid calls-grid-six'
  return 'calls-grid calls-grid-many'
}

/* ── Phase 18: in-call chat + add participant ──────────────────────────
 * In-call chat is ephemeral: relayed over the existing WebSocket
 * (`call.chat` / `group_call.chat`), never persisted, gone when the
 * call screen closes. The UI label says exactly that. */

export const CALL_CHAT_MAX_CHARS = 500
export const CALL_CHAT_LABEL = 'Call chat — messages disappear when call ends'

export interface CallChatMessage {
  id: string
  fromId: number
  fromName: string
  text: string
  mine: boolean
  at: number
}

/** Trim + cap like the server does; null when nothing sendable remains. */
export function sanitizeCallChatText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim().slice(0, CALL_CHAT_MAX_CHARS).trim()
  return text || null
}

let callChatSeq = 0
export function makeCallChatMessage(
  fromId: number,
  fromName: string,
  text: string,
  mine: boolean,
  at = Date.now(),
): CallChatMessage {
  callChatSeq += 1
  return { id: `${fromId}:${at}:${callChatSeq}`, fromId, fromName, text, mine, at }
}

/** Append with a hard cap so a long call cannot grow the list unbounded. */
export function appendCallChat(
  list: CallChatMessage[],
  msg: CallChatMessage,
  cap = 100,
): CallChatMessage[] {
  if (list.some((m) => m.id === msg.id)) return list
  const next = [...list, msg]
  return next.length > cap ? next.slice(next.length - cap) : next
}

export interface CallPerson {
  id: number
  name: string
  avatar?: string | null
}

interface ConversationLike {
  id: number
  is_group?: boolean
  members?: Array<{
    user_id: number
    display_name?: string | null
    username?: string | null
    avatar_url?: string | null
  }>
}

/**
 * People the user can add to a call, drawn from conversations already
 * loaded in the chat store (no extra fetch, no invented contacts).
 * Deduped by user id, self and excluded ids removed, name-sorted.
 */
export function callChatCandidates(
  conversations: ConversationLike[],
  myId: number | null | undefined,
  excludeIds: Array<number | null | undefined> = [],
): CallPerson[] {
  const excluded = new Set(excludeIds.filter((x): x is number => x != null))
  const byId = new Map<number, CallPerson>()
  for (const conv of conversations || []) {
    for (const m of conv.members || []) {
      if (m.user_id == null || m.user_id === myId || excluded.has(m.user_id)) continue
      if (byId.has(m.user_id)) continue
      byId.set(m.user_id, {
        id: m.user_id,
        name: cleanName(m.display_name) || cleanName(m.username) || `User ${m.user_id}`,
        avatar: m.avatar_url || null,
      })
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * An existing group conversation that already contains everyone needed
 * for an ad-hoc group call, so adding a participant reuses it instead
 * of creating a new group every time. Smallest such group wins.
 */
export function findGroupConversationId(
  conversations: ConversationLike[],
  requiredIds: number[],
): number | null {
  let best: { id: number; size: number } | null = null
  for (const conv of conversations || []) {
    if (!conv.is_group) continue
    const memberIds = new Set((conv.members || []).map((m) => m.user_id))
    if (!requiredIds.every((id) => memberIds.has(id))) continue
    if (!best || memberIds.size < best.size) best = { id: conv.id, size: memberIds.size }
  }
  return best?.id ?? null
}

/* ── Phase 24: reactions, raise hand, quality, call links ─────────────
 * Reactions/hand are ephemeral WS signals validated server-side
 * against the live call/room, exactly like call chat. The emoji list
 * here must match the server allowlist. */

export const CALL_REACTIONS = ['❤️', '👍', '👏', '😂', '😮', '🎉'] as const
export type CallReaction = (typeof CALL_REACTIONS)[number]

export function isCallReaction(value: unknown): value is CallReaction {
  return typeof value === 'string' && (CALL_REACTIONS as readonly string[]).includes(value)
}

export interface FloatingReaction {
  id: string
  emoji: CallReaction
  fromName: string
  mine: boolean
  at: number
}

let reactionSeq = 0
export function makeFloatingReaction(
  emoji: CallReaction,
  fromName: string,
  mine: boolean,
  at = Date.now(),
): FloatingReaction {
  reactionSeq += 1
  return { id: `r${at}:${reactionSeq}`, emoji, fromName, mine, at }
}

/** Keep only reactions younger than ttl, capped so the overlay stays calm. */
export function pruneReactions(
  list: FloatingReaction[],
  now = Date.now(),
  ttlMs = 3500,
  cap = 8,
): FloatingReaction[] {
  const fresh = list.filter((r) => now - r.at < ttlMs)
  return fresh.length > cap ? fresh.slice(fresh.length - cap) : fresh
}

/** Raised-hand set update: returns a new Set, never mutates the old. */
export function toggleRaisedHand(
  hands: ReadonlySet<number>,
  userId: number,
  raised: boolean,
): Set<number> {
  const next = new Set(hands)
  if (raised) next.add(userId)
  else next.delete(userId)
  return next
}

/* Call quality from REAL RTC stats only. No stats -> null -> the UI
 * shows nothing rather than inventing a quality label. */
export type CallQuality = 'good' | 'fair' | 'poor'

export interface CallStatsSample {
  rttMs: number | null
  jitterMs: number | null
  lossPct: number | null
}

export function classifyCallQuality(sample: CallStatsSample): CallQuality | null {
  const { rttMs, jitterMs, lossPct } = sample
  if (rttMs == null && jitterMs == null && lossPct == null) return null
  if (
    (rttMs != null && rttMs > 600) ||
    (jitterMs != null && jitterMs > 80) ||
    (lossPct != null && lossPct > 8)
  ) {
    return 'poor'
  }
  if (
    (rttMs != null && rttMs > 300) ||
    (jitterMs != null && jitterMs > 40) ||
    (lossPct != null && lossPct > 3)
  ) {
    return 'fair'
  }
  return 'good'
}

export function callQualityLabel(quality: CallQuality): string {
  return quality === 'good'
    ? 'Connection: Good'
    : quality === 'fair'
      ? 'Connection: Fair'
      : 'Connection: Poor'
}

interface StatsLike {
  type?: string
  state?: string
  nominated?: boolean
  currentRoundTripTime?: number
  jitter?: number
  packetsLost?: number
  packetsReceived?: number
}

/**
 * Extract one sample from an RTCStatsReport (or any iterable of stat
 * objects). Loss is computed against the previous inbound counters so
 * it reflects the recent window, not the whole call.
 */
export function sampleCallStats(
  report: Iterable<StatsLike>,
  prev: { lost: number; received: number } | null,
): { sample: CallStatsSample; counters: { lost: number; received: number } | null } {
  let rttMs: number | null = null
  let jitterMs: number | null = null
  let lost = 0
  let received = 0
  let sawInbound = false
  for (const stat of report) {
    if (!stat || typeof stat !== 'object') continue
    if (
      stat.type === 'candidate-pair' &&
      (stat.nominated || stat.state === 'succeeded') &&
      typeof stat.currentRoundTripTime === 'number'
    ) {
      rttMs = Math.round(stat.currentRoundTripTime * 1000)
    }
    if (stat.type === 'inbound-rtp') {
      sawInbound = true
      if (typeof stat.jitter === 'number') {
        jitterMs = Math.max(jitterMs ?? 0, Math.round(stat.jitter * 1000))
      }
      lost += Math.max(0, stat.packetsLost || 0)
      received += Math.max(0, stat.packetsReceived || 0)
    }
  }
  let lossPct: number | null = null
  if (sawInbound && prev) {
    const dLost = Math.max(0, lost - prev.lost)
    const dReceived = Math.max(0, received - prev.received)
    const total = dLost + dReceived
    if (total >= 20) lossPct = Math.round((dLost / total) * 1000) / 10
  }
  return {
    sample: { rttMs, jitterMs, lossPct },
    counters: sawInbound ? { lost, received } : prev,
  }
}

/* Call links */
export type CallLinkState = 'active' | 'expired' | 'revoked'

export interface CallLink {
  id?: number
  token: string
  call_type: CallType
  state: CallLinkState
  expires_at: string | null
  use_count: number
  created_at?: string | null
  host?: { display_name: string; username: string; avatar_url?: string | null }
}

export function callLinkUrl(token: string, origin: string): string {
  return `${origin.replace(/\/$/, '')}/call/${encodeURIComponent(token)}`
}

export function callLinkExpiryLabel(link: Pick<CallLink, 'state' | 'expires_at'>, now = new Date()): string {
  if (link.state === 'revoked') return 'Revoked'
  if (link.state === 'expired') return 'Expired'
  if (!link.expires_at) return 'No expiry'
  const ms = new Date(link.expires_at).getTime() - now.getTime()
  if (!Number.isFinite(ms) || ms <= 0) return 'Expired'
  const hours = Math.floor(ms / 3_600_000)
  if (hours < 1) return 'Expires in under an hour'
  if (hours < 24) return `Expires in ${hours}h`
  const days = Math.floor(hours / 24)
  return days === 1 ? 'Expires in 1 day' : `Expires in ${days} days`
}
