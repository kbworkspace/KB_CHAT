/**
 * Communities data helpers (Phase 9).
 *
 * Backend truth: GET /api/communities only returns communities the user
 * owns or can reach through a linked group they belong to. There is no
 * public discovery, join/leave, invite, category, privacy, or role API.
 * Member rosters are derived from conversations already loaded in the
 * chat list, so they can be incomplete; group member_count values sum
 * to *memberships* (one person in two groups counts twice), never to a
 * unique member total unless every roster is known complete.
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
  return {
    id,
    name: cleanText(raw?.name) || 'Untitled community',
    description: cleanText(raw?.description) || null,
    owner_id: Number.isFinite(ownerId) ? ownerId : null,
    created_at: typeof raw?.created_at === 'string' && raw.created_at ? raw.created_at : null,
    groups,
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
