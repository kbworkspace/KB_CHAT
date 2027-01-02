// Community rows plus the Phase 18 fields the shared normalizer strips.
// Extracted from CommunitiesPanel (Phase 46) so the idle prefetcher can
// store exactly the rows the panel renders, without importing the
// code-split panel chunk. The prefetcher dynamic-imports this module
// during idle, so it stays out of the main bundle.
import { normalizeCommunity, type Community } from './communities'

export type CommunityRoleEx = 'owner' | 'admin' | 'member' | 'pending' | 'linked' | null
export type CommunityEx = Community & {
  is_public: boolean
  role: CommunityRoleEx
  joined: boolean
  member_count: number | null
  group_count: number | null
  muted: boolean
  pending_count: number
  invite_code: string | null
  invite_expires_at: string | null
  invite_max_uses: number | null
  invite_uses: number | null
}

const finiteOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
}

export function normalizeCommunityEx(raw: any): CommunityEx | null {
  const base = normalizeCommunity(raw)
  if (!base) return null
  const role = ['owner', 'admin', 'member', 'pending', 'linked'].includes(raw?.role) ? raw.role : null
  return {
    ...base,
    is_public: raw?.is_public === true,
    role,
    joined: raw?.joined === true || role === 'owner' || role === 'admin' || role === 'member',
    member_count: finiteOrNull(raw?.member_count),
    group_count: finiteOrNull(raw?.group_count),
    muted: raw?.muted === true,
    pending_count: finiteOrNull(raw?.pending_count) ?? 0,
    invite_code: typeof raw?.invite_code === 'string' ? raw.invite_code : null,
    invite_expires_at: typeof raw?.invite_expires_at === 'string' ? raw.invite_expires_at : null,
    invite_max_uses: finiteOrNull(raw?.invite_max_uses),
    invite_uses: finiteOrNull(raw?.invite_uses),
  }
}

/**
 * Phase 52: a malformed (non-array) success payload is NOT an empty
 * list. Callers that render/cache must use this parser and treat
 * null as an honest load error, keeping any good cached rows.
 */
export function parseCommunityExList(raw: unknown): CommunityEx[] | null {
  if (!Array.isArray(raw)) return null
  const seen = new Set<number>()
  const out: CommunityEx[] = []
  for (const row of raw) {
    const c = normalizeCommunityEx(row)
    if (!c || seen.has(c.id)) continue
    seen.add(c.id)
    out.push(c)
  }
  return out
}

export function normalizeCommunityExList(raw: unknown): CommunityEx[] {
  return parseCommunityExList(raw) ?? []
}
