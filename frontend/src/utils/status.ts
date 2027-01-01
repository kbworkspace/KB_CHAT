/**
 * Phase 7 — Status design/UX helpers (pure, testable).
 *
 * The backend contract is unchanged: feed returns flat per-status rows in
 * `recent` (unseen) and `viewed`, newest first; `background` is an opaque
 * string stored on the row. Everything here is presentation logic only.
 */

export interface StatusLike {
  id: number
  user_id?: number
  display_name?: string | null
  username?: string | null
  avatar_url?: string | null
  content?: string | null
  caption?: string | null
  media_url?: string | null
  media_type?: string | null
  background?: string | null
  privacy?: string | null
  created_at?: string | null
  expires_at?: string | null
  viewed?: boolean
  is_own?: boolean
  view_count?: number
  viewers?: any[] | null
  link_url?: string | null
  font_style?: string | null
  mentions?: { user_id: number; display_name?: string | null; username?: string | null }[]
  mentioned_me?: boolean
  /** Owner-only audience snapshot detail; empty for non-owners. */
  audience?: { user_id: number; display_name?: string | null; username?: string | null; avatar_url?: string | null }[]
  /** Owner-only; null for non-owners (size must not leak). */
  audience_count?: number | null
  allowed_user_ids?: number[]
  my_reaction?: string | null
  reaction_counts?: Record<string, number>
  reaction_count?: number
  reactions?: any[] | null
  kind?: string | null
  prompt_id?: string | null
  prompt_text?: string | null
}

export interface StatusGroup {
  userId: number
  displayName: string
  avatarUrl: string | null
  statuses: StatusLike[]
  /** Oldest-first list the viewer should play through. */
  playable: StatusLike[]
  latestAt: string | null
  unseenCount: number
}

/**
 * Group flat feed rows by person. A person with any unseen status belongs
 * in "New" even if some of their older updates were already viewed — the
 * old UI split one person across Recent and Viewed, which read as two
 * different people. Groups keep newest-activity-first order.
 */
export function groupStatuses(recent: StatusLike[], viewed: StatusLike[]): {
  fresh: StatusGroup[]
  seen: StatusGroup[]
} {
  const byUser = new Map<number, StatusGroup>()
  const add = (s: StatusLike, unseen: boolean) => {
    const uid = s.user_id ?? -s.id
    let g = byUser.get(uid)
    if (!g) {
      g = {
        userId: uid,
        displayName: s.display_name || s.username || 'Someone',
        avatarUrl: s.avatar_url || null,
        statuses: [],
        playable: [],
        latestAt: s.created_at || null,
        unseenCount: 0,
      }
      byUser.set(uid, g)
    }
    g.statuses.push(s)
    if (unseen) g.unseenCount += 1
    if (!g.avatarUrl && s.avatar_url) g.avatarUrl = s.avatar_url
    if (s.created_at && (!g.latestAt || s.created_at > g.latestAt)) g.latestAt = s.created_at
  }
  ;(recent || []).forEach((s) => add(s, true))
  ;(viewed || []).forEach((s) => add(s, false))

  const groups = [...byUser.values()]
  for (const g of groups) {
    // Feed rows arrive newest-first; playback should run oldest → newest.
    g.statuses.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    g.playable = [...g.statuses].reverse()
  }
  groups.sort((a, b) => String(b.latestAt || '').localeCompare(String(a.latestAt || '')))
  return {
    fresh: groups.filter((g) => g.unseenCount > 0),
    seen: groups.filter((g) => g.unseenCount === 0),
  }
}

/** Index the viewer should open at: first unseen update, else the first. */
export function firstUnseenIndex(group: StatusGroup): number {
  const i = group.playable.findIndex((s) => !s.viewed)
  return i >= 0 ? i : 0
}

/* ── Text-status backgrounds ─────────────────────────────────────────────
 * Calm, named, original Kronizen colours. The stored value is the class
 * name (same opaque-string contract as before); legacy saturated
 * Tailwind gradient classes map onto the nearest calm colour so old
 * statuses stop shouting too. */
export interface StatusBackground {
  id: string
  label: string
  className: string
}

export const STATUS_BACKGROUNDS: StatusBackground[] = [
  { id: 'midnight', label: 'Midnight', className: 'status-bg-midnight' },
  { id: 'violet', label: 'Violet dusk', className: 'status-bg-violet' },
  { id: 'forest', label: 'Forest', className: 'status-bg-forest' },
  { id: 'ember', label: 'Ember', className: 'status-bg-ember' },
  { id: 'ocean', label: 'Deep ocean', className: 'status-bg-ocean' },
  { id: 'plum', label: 'Plum', className: 'status-bg-plum' },
  { id: 'slate', label: 'Slate', className: 'status-bg-slate' },
  { id: 'sand', label: 'Warm sand', className: 'status-bg-sand' },
]

const LEGACY_BACKGROUNDS: Record<string, string> = {
  'bg-gradient-to-br from-violet-600 to-indigo-600': 'status-bg-violet',
  'bg-gradient-to-br from-emerald-500 to-teal-600': 'status-bg-forest',
  'bg-gradient-to-br from-rose-500 to-orange-500': 'status-bg-ember',
  'bg-gradient-to-br from-blue-600 to-cyan-500': 'status-bg-ocean',
  'bg-slate-900': 'status-bg-slate',
}

export function resolveStatusBackground(background?: string | null): string {
  if (!background) return 'status-bg-midnight'
  if (STATUS_BACKGROUNDS.some((b) => b.className === background)) return background
  return LEGACY_BACKGROUNDS[background] || 'status-bg-midnight'
}

/** Readable text size for a text status: short thoughts stay large. */
export function statusTextClass(content?: string | null): string {
  const len = (content || '').trim().length
  if (len <= 40) return 'status-text-xl'
  if (len <= 90) return 'status-text-lg'
  if (len <= 150) return 'status-text-md'
  return 'status-text-sm'
}

/* ── Labels ────────────────────────────────────────────────────────────── */

export function privacyLabel(privacy?: string | null, selectedCount?: number): string {
  if (privacy === 'nobody') return 'Only you'
  if (privacy === 'close_friends') return 'Close Friends'
  if (privacy === 'selected') {
    return selectedCount && selectedCount > 0
      ? `${selectedCount} selected ${selectedCount === 1 ? 'person' : 'people'}`
      : 'Selected people'
  }
  return 'My contacts'
}

/** "2h left" / "45m left" / "Expiring soon" from expires_at (24h life). */
export function timeLeftLabel(expiresAt?: string | null, now = Date.now()): string {
  if (!expiresAt) return ''
  const ms = new Date(expiresAt).getTime() - now
  if (!Number.isFinite(ms)) return ''
  if (ms <= 0) return 'Expired'
  const mins = Math.round(ms / 60000)
  if (mins < 60) return mins <= 1 ? 'Expiring soon' : `${mins}m left`
  const hours = Math.floor(mins / 60)
  const rem = mins % 60
  return rem > 0 && hours < 6 ? `${hours}h ${rem}m left` : `${hours}h left`
}

/** Compact relative time: "now", "12m", "3h", "Yesterday", "12 Dec". */
export function statusTimeLabel(iso?: string | null, now = Date.now()): string {
  if (!iso) return ''
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return ''
  const mins = Math.max(0, Math.floor((now - t) / 60000))
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const d = new Date(t)
  const yesterday = new Date(now - 86400000)
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export function statusTitle(s: StatusLike): string {
  const text = (s.caption || s.content || '').trim()
  if (text) return text
  if (s.media_type === 'image') return 'Photo'
  if (s.media_type === 'video') return 'Video'
  if (s.media_type === 'audio') return 'Voice note'
  return 'Status'
}

/* ── Phase 25: text font styles + reaction summary ─────────────── */
export const STATUS_FONTS = [
  { id: 'classic', label: 'Classic', className: 'status-font-classic' },
  { id: 'bold', label: 'Bold', className: 'status-font-bold' },
  { id: 'serif', label: 'Serif', className: 'status-font-serif' },
  { id: 'mono', label: 'Typewriter', className: 'status-font-mono' },
] as const

export function statusFontClass(fontStyle?: string | null): string {
  return STATUS_FONTS.find((f) => f.id === fontStyle)?.className || 'status-font-classic'
}

/** "❤️ 3 · 🔥 1" from owner-only counts; empty string when none. */
export function reactionSummary(counts?: Record<string, number> | null): string {
  if (!counts) return ''
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([emoji, n]) => `${emoji} ${n}`)
    .join(' · ')
}

/** Hostname for a link sticker, honest fallback to the raw URL. */
export function linkHost(url?: string | null): string {
  if (!url) return ''
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return url }
}

export const STATUS_REACTIONS = [
  { emoji: '❤️', label: 'Love' },
  { emoji: '😂', label: 'Laugh' },
  { emoji: '😮', label: 'Wow' },
  { emoji: '👏', label: 'Applause' },
  { emoji: '🔥', label: 'Fire' },
] as const

/* ── Phase 41: Morning Feather + Paper Plane ─────────────────────── */
export interface FeatherToday {
  prompt_id: string
  date: string
  prompt_en: string
  already_answered?: boolean
  my_status_id?: number | null
}

export interface PaperPlaneLike {
  id: number
  note: string
  prompt?: string | null
  reveal_sender?: boolean
  sender?: { user_id: number; display_name?: string | null; username?: string | null; avatar_url?: string | null } | null
  recipient?: { user_id: number; display_name?: string | null; username?: string | null; avatar_url?: string | null } | null
  reply_text?: string | null
  thank_emoji?: string | null
  created_at?: string | null
  expires_at?: string | null
}

/** Badge label for a status kind; null for ordinary statuses. */
export function statusKindBadge(s: Pick<StatusLike, 'kind'>): string | null {
  if (s?.kind === 'feather') return 'Morning Feather'
  if (s?.kind === 'plane') return 'Paper Plane'
  return null
}

/** True when any status in a person's group is a feather. */
export function groupHasFeather(statuses: StatusLike[]): boolean {
  return (statuses || []).some((s) => s.kind === 'feather')
}

/** localStorage key remembering today's feather-card dismissal. */
export function featherDismissKey(dateIso: string): string {
  return `kz_feather_dismissed_${dateIso}`
}

export function isFeatherDismissed(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  dateIso: string,
): boolean {
  try { return !!storage?.getItem(featherDismissKey(dateIso)) } catch { return false }
}

/** Honest sender label: anonymous planes never guess a name. */
export function planeSenderLabel(plane: PaperPlaneLike): string {
  if (!plane.reveal_sender || !plane.sender) return 'Anonymous friend'
  return plane.sender.display_name || plane.sender.username || 'Someone'
}

export function canSendPlane(note: string, recipientId: number | null): boolean {
  const n = note.trim()
  return !!recipientId && n.length > 0 && n.length <= 500
}

export const PLANE_THANKS = [
  { emoji: '🙏', label: 'Thank you' },
  { emoji: '❤️', label: 'Love' },
  { emoji: '😊', label: 'Smile' },
  { emoji: '👏', label: 'Applause' },
] as const

/* ── Phase 50: audience badge + mention helpers ─────────────────── */
export const STATUS_MENTION_LIMIT = 10

/** Viewer badge label. Count is shown only to the owner (the backend
 * sends audience_count=null to everyone else, so a selected viewer
 * cannot learn how many other people were picked). */
export function audienceBadgeLabel(
  privacy?: string | null,
  isOwn?: boolean,
  audienceCount?: number | null,
): string {
  if (privacy === 'nobody') return isOwn ? 'Only me' : 'Only you'
  if (privacy === 'close_friends') {
    return isOwn && audienceCount != null && audienceCount > 0
      ? `Close Friends · ${audienceCount}`
      : 'Close Friends'
  }
  if (privacy === 'selected') {
    return isOwn && audienceCount != null && audienceCount > 0
      ? `Selected people · ${audienceCount}`
      : 'Selected people'
  }
  return 'My contacts'
}

export interface PeopleLike {
  id?: number
  user_id?: number
  display_name?: string | null
  username?: string | null
}

export function personName(p?: PeopleLike | null): string {
  const name = p?.display_name || p?.username
  return typeof name === 'string' && name.trim() ? name : 'Someone'
}

/** Phase 50.1: normalize an untrusted people payload (contacts /
 * Close Friends friends) into safe rows. A malformed payload must
 * degrade to an empty/short list, never crash the composer render
 * (Krishna's blank screen when tapping an audience). Accepts a bare
 * array or a {contacts|items|friends: [...]} wrapper; drops null /
 * id-less rows; coerces names to strings. */
export interface SafePerson {
  id: number
  display_name: string | null
  username: string | null
  avatar_url: string | null
}
export function normalizePeople(data: unknown): SafePerson[] {
  const rows: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as any)?.contacts)
      ? (data as any).contacts
      : Array.isArray((data as any)?.items)
        ? (data as any).items
        : Array.isArray((data as any)?.friends)
          ? (data as any).friends
          : []
  const out: SafePerson[] = []
  const seen = new Set<number>()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const id = Number(r.id ?? r.user_id)
    if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      display_name: typeof r.display_name === 'string' && r.display_name.trim() ? r.display_name : null,
      username: typeof r.username === 'string' && r.username.trim() ? r.username : null,
      avatar_url: typeof r.avatar_url === 'string' && r.avatar_url ? r.avatar_url : null,
    })
  }
  return out
}

/** Phase 50.1: normalize an id list (Close Friends / selected). */
export function normalizeIds(data: unknown): number[] {
  if (!Array.isArray(data)) return []
  const out: number[] = []
  for (const v of data) {
    const id = Number(v)
    if (Number.isFinite(id) && id > 0 && !out.includes(id)) out.push(id)
  }
  return out
}

/** "Asha, Bala and 2 more" from ids + a contacts list. */
export function peopleNamesSummary(
  ids: number[],
  people: PeopleLike[],
  maxNames = 3,
): string {
  const safeIds = normalizeIds(ids)
  if (!safeIds.length) return ''
  const byId = new Map(normalizePeople(people).map((p) => [p.id, p]))
  // Unknown ids (contacts not loaded yet) are counted, never guessed.
  const names = safeIds.filter((id) => byId.has(id)).map((id) => personName(byId.get(id)))
  if (!names.length) return ''
  const shown = names.slice(0, maxNames)
  const rest = safeIds.length - shown.length
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ')
}

/** Mentioned ids that cannot see the status under the chosen audience
 * (so they will not be notified). Contacts = everyone picked from the
 * contacts list can see it; close-friends unknown (null) = no warning
 * until the list loads. */
export function mentionsOutsideAudience(
  mentionIds: number[],
  privacy: string,
  selectedIds: number[],
  closeFriendIds: number[] | null,
): number[] {
  const mentions = normalizeIds(mentionIds)
  if (!mentions.length) return []
  if (privacy === 'nobody') return mentions
  if (privacy === 'selected') {
    const picked = normalizeIds(selectedIds)
    return mentions.filter((id) => !picked.includes(id))
  }
  if (privacy === 'close_friends') {
    if (!Array.isArray(closeFriendIds)) return []
    const friends = normalizeIds(closeFriendIds)
    return mentions.filter((id) => !friends.includes(id))
  }
  return []
}

/** Clear composer summary: who will actually see this. */
export function audienceSummary(
  privacy: string,
  selectedIds: number[],
  closeFriendIds: number[] | null,
  people: PeopleLike[],
): string {
  if (privacy === 'nobody') return 'Only me — nobody else can see it'
  if (privacy === 'selected') {
    const picked = normalizeIds(selectedIds)
    if (!picked.length) return 'Selected people — pick at least one person'
    const names = peopleNamesSummary(picked, people)
    return `Selected people · ${picked.length} ${picked.length === 1 ? 'person' : 'people'}${names ? `: ${names}` : ''}`
  }
  if (privacy === 'close_friends') {
    if (!Array.isArray(closeFriendIds)) return 'Close Friends — loading your list…'
    const friends = normalizeIds(closeFriendIds)
    if (!friends.length) return 'Close Friends — your list is empty'
    const names = peopleNamesSummary(friends, people)
    return `Close Friends · ${friends.length} ${friends.length === 1 ? 'person' : 'people'}${names ? `: ${names}` : ''}`
  }
  return 'My contacts — people you chat with can see it'
}
