/**
 * Channels data helpers (Phase 10).
 *
 * Backend truth: GET /api/channels returns up to 200 public channels
 * (newest first) with real follower/post counts, followed/is_owner/
 * is_admin flags, unread counts, and optional category/icon/cover/
 * avatar fields. Owner/admins post and create polls; owner/admins/
 * followers read posts and polls, react, and vote (Phase 23). There
 * is no views, comments, verified, or activity-ranking API — nothing
 * here invents one. "Most followed" is a plain sort by the real
 * follower count, never "trending".
 */

export interface Channel {
  id: number
  name: string
  description: string | null
  owner_id: number | null
  is_owner: boolean
  is_admin: boolean
  admin_count: number
  unread_count: number
  followed: boolean
  follower_count: number
  post_count: number
  avatar_url: string | null
  icon: string | null
  cover_theme: string | null
  cover_url: string | null
  category: string | null
  avatar_theme: string | null
  created_at: string | null
}

export type ChannelTab = 'discover' | 'following' | 'yours'
export type ChannelRole = 'owner' | 'admin' | 'following' | 'discover'

export const CHANNEL_CATEGORIES = [
  { id: 'tech', label: 'Technology' },
  { id: 'gaming', label: 'Gaming' },
  { id: 'design', label: 'Design' },
  { id: 'ai', label: 'AI & tools' },
  { id: 'music', label: 'Music' },
] as const

export const CHANNEL_NAME_MAX = 100
export const CHANNEL_DESC_MAX = 500
export const CHANNEL_POST_MAX = 2000

const finiteCount = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

const cleanText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : ''

const cleanOrNull = (value: unknown): string | null => cleanText(value) || null

/** Normalize legacy/partial API rows; returns null for unusable rows. */
export function normalizeChannel(raw: any): Channel | null {
  const id = Number(raw?.id)
  if (!Number.isFinite(id)) return null
  const ownerId = Number(raw?.owner_id)
  const category = cleanText(raw?.category).toLowerCase()
  return {
    id,
    name: cleanText(raw?.name) || 'Untitled channel',
    description: cleanOrNull(raw?.description),
    owner_id: Number.isFinite(ownerId) ? ownerId : null,
    is_owner: raw?.is_owner === true,
    is_admin: raw?.is_admin === true,
    admin_count: finiteCount(raw?.admin_count),
    unread_count: finiteCount(raw?.unread_count),
    followed: raw?.followed === true,
    follower_count: finiteCount(raw?.follower_count),
    post_count: finiteCount(raw?.post_count),
    avatar_url: cleanOrNull(raw?.avatar_url),
    icon: cleanOrNull(raw?.icon),
    cover_theme: cleanOrNull(raw?.cover_theme),
    cover_url: cleanOrNull(raw?.cover_url),
    // Only stored, known categories count — never keyword-guessed.
    category: CHANNEL_CATEGORIES.some((c) => c.id === category) ? category : null,
    avatar_theme: cleanOrNull(raw?.avatar_theme),
    created_at: typeof raw?.created_at === 'string' && raw.created_at ? raw.created_at : null,
  }
}

export function normalizeChannels(raw: unknown): Channel[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  const out: Channel[] = []
  for (const row of raw) {
    const c = normalizeChannel(row)
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    out.push(c)
  }
  return out
}

export function channelRole(c: Channel): ChannelRole {
  if (c.is_owner) return 'owner'
  if (c.is_admin) return 'admin'
  if (c.followed) return 'following'
  return 'discover'
}

/** Owner or appointed admin may post/poll/pin (Phase 23). */
export function canPostToChannel(c: Channel): boolean {
  return c.is_owner || c.is_admin
}

export function categoryLabel(id: string | null): string | null {
  return CHANNEL_CATEGORIES.find((c) => c.id === id)?.label ?? null
}

export interface ChannelGroups {
  discover: Channel[]
  following: Channel[]
  yours: Channel[]
  mostFollowed: Channel[]
  /** Real tab totals, unaffected by search/category filtering. */
  counts: Record<ChannelTab, number>
  /** Filtered counts, for the separate search-result line only. */
  visibleCounts: Record<ChannelTab, number>
  resultCount: number
}

/**
 * Group channels truthfully. Discover = public channels you neither own,
 * admin, nor follow; Following = followed (owned/admin channels live in
 * Yours, never double-counted); mostFollowed = discover sorted by real follower
 * count, ties broken by post count then name. Search matches name,
 * description, and stored category label. Category filter uses the
 * stored category only.
 */
export function groupChannels(
  channels: Channel[],
  query: string,
  category: string | null,
  sortAz: boolean,
): ChannelGroups {
  const q = query.trim().toLowerCase()
  const matches = (c: Channel) => {
    if (category && c.category !== category) return false
    if (!q) return true
    return (
      c.name.toLowerCase().includes(q) ||
      (c.description || '').toLowerCase().includes(q) ||
      (categoryLabel(c.category) || '').toLowerCase().includes(q)
    )
  }
  const visible = channels.filter(matches)
  const byName = (a: Channel, b: Channel) => a.name.localeCompare(b.name)
  const order = (list: Channel[]) => (sortAz ? [...list].sort(byName) : list)

  const yours = order(visible.filter((c) => canPostToChannel(c)))
  const following = order(visible.filter((c) => !canPostToChannel(c) && c.followed))
  const discover = order(visible.filter((c) => !canPostToChannel(c) && !c.followed))
  const mostFollowed = [...discover]
    .filter((c) => c.follower_count > 0)
    .sort(
      (a, b) =>
        b.follower_count - a.follower_count ||
        b.post_count - a.post_count ||
        byName(a, b),
    )
    .slice(0, 5)

  const totals = {
    discover: channels.filter((c) => !canPostToChannel(c) && !c.followed).length,
    following: channels.filter((c) => !canPostToChannel(c) && c.followed).length,
    yours: channels.filter((c) => canPostToChannel(c)).length,
  }
  const visibleCounts = {
    discover: discover.length,
    following: following.length,
    yours: yours.length,
  }
  return {
    discover,
    following,
    yours,
    mostFollowed,
    counts: totals,
    visibleCounts,
    resultCount: visible.length,
  }
}

export function validateChannelForm(name: string, description: string): string | null {
  if (!name.trim()) return 'Add a name for your channel.'
  if (name.trim().length > CHANNEL_NAME_MAX) return `Name must be ${CHANNEL_NAME_MAX} characters or fewer.`
  if (description.trim().length > CHANNEL_DESC_MAX) return `Description must be ${CHANNEL_DESC_MAX} characters or fewer.`
  return null
}

export function validatePollForm(question: string, options: string[]): string | null {
  if (!question.trim()) return 'Add a poll question.'
  if (options.map((o) => o.trim()).filter(Boolean).length < 2) return 'Add at least two options.'
  return null
}

/** Media URLs embedded in post text (uploads are stored as URLs in content). */
const URL_RE = /(https?:\/\/[^\s)]+)/gi
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp|avif)(\?|#|$)/i
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i

export const isVideoUrl = (u: string) => /\/video\/upload\//i.test(u) || VIDEO_EXT_RE.test(u)
export const isImageUrl = (u: string) =>
  !isVideoUrl(u) && (/\/image\/upload\//i.test(u) || IMAGE_EXT_RE.test(u))

export function postUrls(content: string): string[] {
  if (!content) return []
  const m = content.match(URL_RE)
  return m ? [...new Set(m)] : []
}

export const postImages = (content: string) => postUrls(content).filter(isImageUrl)
export const postVideos = (content: string) => postUrls(content).filter(isVideoUrl)
export const postHasMedia = (content: string) =>
  postImages(content).length > 0 || postVideos(content).length > 0

export function postText(content: string): string {
  const media = [...postImages(content), ...postVideos(content)]
  let text = content || ''
  for (const u of media) text = text.split(u).join('')
  text = text.replace(/\n{3,}/g, '\n\n').trim()
  if (/^\.\w{2,5}$/.test(text)) return ''
  return text || (media.length ? '' : (content || '').trim())
}

export interface ReactionSummary {
  /** Top emojis by count (screenshot pill shows up to four). */
  emojis: string[]
  /** Real total across every emoji — never estimated. */
  total: number
  mine: boolean
}

/** Phase 23.1 reaction pill: top emojis + real total count. */
export function summarizeReactions(
  reactions: { emoji?: unknown; count?: unknown; mine?: unknown }[] | null | undefined,
  max = 4,
): ReactionSummary {
  const rows = (Array.isArray(reactions) ? reactions : [])
    .map((r) => ({
      emoji: typeof r?.emoji === 'string' ? r.emoji : '',
      count: finiteCount(r?.count),
      mine: r?.mine === true,
    }))
    .filter((r) => r.emoji && r.count > 0)
    .sort((a, b) => b.count - a.count)
  return {
    emojis: rows.slice(0, Math.max(0, max)).map((r) => r.emoji),
    total: rows.reduce((sum, r) => sum + r.count, 0),
    mine: rows.some((r) => r.mine),
  }
}

/** Centre date pill label: Today / Yesterday / 12 Dec 2026. */
export function channelDayLabel(
  iso: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!iso) return 'Updates'
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`
  const d = new Date(normalized)
  if (isNaN(d.getTime())) return 'Updates'
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })
}

export interface ChannelMediaItem {
  postId: number | string
  url: string
  kind: 'image' | 'video'
  createdAt: string | null
}

/**
 * Post media for the Media tab, newest first. Channel avatar/cover URLs
 * are excluded so identity images are never presented as post media
 * (they get their own labelled tiles in the panel).
 */
export function extractChannelMedia(
  posts: any[],
  excludeUrls: (string | null | undefined)[] = [],
): ChannelMediaItem[] {
  const excluded = new Set(excludeUrls.filter(Boolean) as string[])
  const seen = new Set<string>()
  const out: ChannelMediaItem[] = []
  const sorted = [...(Array.isArray(posts) ? posts : [])].sort(
    (a, b) => new Date(b?.created_at || 0).getTime() - new Date(a?.created_at || 0).getTime(),
  )
  for (const p of sorted) {
    const content = typeof p?.content === 'string' ? p.content : ''
    for (const url of [...postImages(content), ...postVideos(content)]) {
      if (excluded.has(url)) continue
      const key = `${p?.id ?? ''}:${url}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        postId: p?.id ?? key,
        url,
        kind: isVideoUrl(url) ? 'video' : 'image',
        createdAt: typeof p?.created_at === 'string' ? p.created_at : null,
      })
    }
  }
  return out
}
