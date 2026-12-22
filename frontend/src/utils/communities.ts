/**
 * Communities data helpers (Phase 9, extended Phase 18 + 21).
 *
 * Backend truth: your list holds communities you own, joined (or have a
 * pending request to), or reach through a linked group. Discover lists
 * public communities with honest category/tag/search and newest or
 * most-members sort. Private communities are invite-only. The complete
 * roster comes from GET /api/communities/{id}/members; conversation-
 * derived rosters below remain only as a card-cluster fallback.
 */

export interface CommunityGroup {
  id: number
  title: string
  avatar_url: string | null
  member_count: number
}

export interface Community {
  id: number
  name: string
  description: string | null
  owner_id: number | null
  created_at: string | null
  groups: CommunityGroup[]
  category: string | null
  tags: string[]
  rules: string | null
  avatar_url: string | null
  cover_url: string | null
  avatar_theme: string | null
  join_mode: 'open' | 'approval'
}

export const COMMUNITY_CATEGORIES = [
  'Study', 'Work', 'Gaming', 'Sports', 'Music',
  'Tech', 'Local', 'Family', 'Faith', 'Other',
] as const

export const COMMUNITY_THEMES = [
  'violet', 'ocean', 'sunset', 'forest', 'rose', 'gold', 'slate',
] as const

/** Gradient pair per avatar theme (generated initials avatar/cover). */
export const COMMUNITY_THEME_GRADIENTS: Record<string, [string, string]> = {
  violet: ['#7c5cfc', '#4c1d95'],
  ocean: ['#0ea5e9', '#1e3a8a'],
  sunset: ['#f97316', '#9a3412'],
  forest: ['#22c55e', '#14532d'],
  rose: ['#f43f5e', '#881337'],
  gold: ['#eab308', '#854d0e'],
  slate: ['#64748b', '#1e293b'],
}

/** Deterministic theme for legacy communities without one stored. */
export function communityTheme(c: Pick<Community, 'avatar_theme' | 'name'>): string {
  if (c.avatar_theme && COMMUNITY_THEME_GRADIENTS[c.avatar_theme]) return c.avatar_theme
  let hash = 0
  for (const ch of c.name || '?') hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return COMMUNITY_THEMES[hash % COMMUNITY_THEMES.length]
}

export function communityInitials(name: string): string {
  const words = (name || '?').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}

/** Parse a tags input ("exams, #notes") like the backend does. */
export function parseTags(input: string): string[] {
  const out: string[] = []
  for (const part of (input || '').split(',')) {
    const tag = part.trim().replace(/^#+/, '').trim().toLowerCase()
    if (tag && !out.includes(tag)) out.push(tag)
  }
  return out
}

export function validateTags(tags: string[]): string | null {
  if (tags.length > 8) return 'At most 8 tags allowed.'
  if (tags.some((t) => t.length > 24)) return 'Each tag must be 24 characters or fewer.'
  return null
}

export type CommunityFilter = 'all' | 'owned' | 'joined'
export type CommunityRole = 'owner' | 'member'

const finiteCount = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

const cleanText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : ''

/** Normalize legacy/partial API rows; returns null for unusable rows. */
export function normalizeCommunity(raw: any): Community | null {
  const id = Number(raw?.id)
  if (!Number.isFinite(id)) return null
  const seen = new Set<number>()
  const groups: CommunityGroup[] = []
  for (const g of Array.isArray(raw?.groups) ? raw.groups : []) {
    const gid = Number(g?.id)
    if (!Number.isFinite(gid) || seen.has(gid)) continue
    seen.add(gid)
    groups.push({
      id: gid,
      title: cleanText(g?.title) || 'Group',
      avatar_url: typeof g?.avatar_url === 'string' && g.avatar_url ? g.avatar_url : null,
      member_count: finiteCount(g?.member_count),
    })
  }
  const ownerId = Number(raw?.owner_id)
  const url = (v: unknown) =>
    typeof v === 'string' && /^(https?:\/\/|\/uploads\/)/.test(v) ? v : null
  return {
    id,
    name: cleanText(raw?.name) || 'Untitled community',
    description: cleanText(raw?.description) || null,
    owner_id: Number.isFinite(ownerId) ? ownerId : null,
    created_at: typeof raw?.created_at === 'string' && raw.created_at ? raw.created_at : null,
    groups,
    category: cleanText(raw?.category) || null,
    tags: Array.isArray(raw?.tags)
      ? raw.tags.filter((t: unknown) => typeof t === 'string' && t.trim()).map((t: string) => t.trim().toLowerCase())
      : [],
    rules: cleanText(raw?.rules) || null,
    avatar_url: url(raw?.avatar_url),
    cover_url: url(raw?.cover_url),
    avatar_theme: cleanText(raw?.avatar_theme) || null,
    join_mode: raw?.join_mode === 'approval' ? 'approval' : 'open',
  }
}

export function normalizeCommunities(raw: unknown): Community[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  const out: Community[] = []
  for (const row of raw) {
    const c = normalizeCommunity(row)
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    out.push(c)
  }
  return out
}

export function communityRole(c: Community, userId: number | null | undefined): CommunityRole {
  return userId != null && c.owner_id === userId ? 'owner' : 'member'
}

export interface CommunityStats {
  groups: number
  /** Sum of group member_counts; people in several groups count several times. */
  memberships: number
  /** Unique people found in loaded conversation rosters. */
  knownMembers: any[]
  knownOnline: number
  /** True only when every linked group's loaded roster covers its count. */
  rosterComplete: boolean
  /** Unique member total when rosterComplete, otherwise null (unknown). */
  memberTotal: number | null
  lastActivityAt: string | null
}

export function communityStats(
  c: Community,
  conversationsById: Map<number, any>,
): CommunityStats {
  const members = new Map<number, any>()
  let memberships = 0
  let rosterComplete = c.groups.length > 0
  let lastActivityAt: string | null = null
  for (const g of c.groups) {
    memberships += g.member_count
    const conv = conversationsById.get(g.id)
    const roster = Array.isArray(conv?.members) ? conv.members : null
    if (!conv || !roster || roster.length < g.member_count) rosterComplete = false
    for (const m of roster || []) {
      const uid = Number(m?.user_id)
      if (Number.isFinite(uid) && !members.has(uid)) members.set(uid, m)
    }
    const at = conv?.last_message?.created_at
    if (typeof at === 'string' && at && (!lastActivityAt || at > lastActivityAt)) {
      lastActivityAt = at
    }
  }
  const knownMembers = [...members.values()]
  return {
    groups: c.groups.length,
    memberships,
    knownMembers,
    knownOnline: knownMembers.filter((m) => m?.is_online).length,
    rosterComplete,
    memberTotal: rosterComplete ? knownMembers.length : null,
    lastActivityAt,
  }
}

/** Honest people label: unique members only when known, else memberships. */
export function peopleLabel(stats: CommunityStats): string {
  if (stats.memberTotal != null) {
    return `${stats.memberTotal} ${stats.memberTotal === 1 ? 'member' : 'members'}`
  }
  if (stats.memberships > 0) {
    return `${stats.memberships} group ${stats.memberships === 1 ? 'membership' : 'memberships'}`
  }
  return 'No groups yet'
}

export function matchesCommunityQuery(c: Community, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return (
    c.name.toLowerCase().includes(q) ||
    (c.description || '').toLowerCase().includes(q) ||
    (c.category || '').toLowerCase().includes(q) ||
    (c.tags || []).some((t) => t.toLowerCase().includes(q.replace(/^#/, ''))) ||
    c.groups.some((g) => g.title.toLowerCase().includes(q))
  )
}

export interface CommunitySections {
  owned: Community[]
  joined: Community[]
  total: number
}

/**
 * Group visible communities into Owned by you / You're in, applying the
 * search query and filter. Sorted by latest known group activity, then
 * name, so ordering never implies popularity or trending.
 */
export function groupCommunities(
  list: Community[],
  userId: number | null | undefined,
  query: string,
  filter: CommunityFilter,
  conversationsById: Map<number, any>,
): CommunitySections {
  const activity = new Map<number, string>()
  for (const c of list) {
    activity.set(c.id, communityStats(c, conversationsById).lastActivityAt || '')
  }
  const sort = (rows: Community[]) =>
    [...rows].sort((a, b) => {
      const byActivity = (activity.get(b.id) || '').localeCompare(activity.get(a.id) || '')
      return byActivity !== 0 ? byActivity : a.name.localeCompare(b.name)
    })
  const visible = list.filter((c) => matchesCommunityQuery(c, query))
  const owned = sort(visible.filter((c) => communityRole(c, userId) === 'owner'))
  const joined = sort(visible.filter((c) => communityRole(c, userId) === 'member'))
  return {
    owned: filter === 'joined' ? [] : owned,
    joined: filter === 'owned' ? [] : joined,
    total: (filter === 'joined' ? 0 : owned.length) + (filter === 'owned' ? 0 : joined.length),
  }
}

export function validateCommunityForm(name: string, description: string): string | null {
  if (!name.trim()) return 'Give your community a name.'
  if (name.trim().length > 100) return 'Name must be 100 characters or fewer.'
  if (description.trim().length > 500) return 'Description must be 500 characters or fewer.'
  return null
}

/** Plain-language visibility, matching the backend's actual rule. */
export function visibilityLabel(role: CommunityRole): string {
  return role === 'owner'
    ? 'You own this community'
    : 'Visible because you are in a linked group'
}
