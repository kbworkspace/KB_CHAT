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
