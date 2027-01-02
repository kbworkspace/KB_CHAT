// Phase 46: prefetch panel DATA (not just code chunks — see
// prefetchPanels) on idle after chat load, into the shared panel cache
// the panels seed from, so the first tap on Status / Calls /
// Communities / Channels paints instantly. Panels still refresh
// silently on open, so prefetched rows are a head start, never stale
// truth. Tasks run one at a time, staggered, and every failure is
// swallowed: prefetching must never surface an error or block chat.
//
// Gates: only when authenticated (caller passes the user id and we
// re-check it before each task, so a logout/account switch stops the
// run), never with the in-app Data Saver setting on, never with the
// browser's save-data / 2G signal (shouldIdlePrefetch).

import { callsApi, channelApi, communityApi, statusApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { getPanelCache, panelCacheAge, setPanelCache, type PanelKind } from './panelCache'
import { shouldIdlePrefetch, type ConnectionLike } from './prefetchPanels'

export const PANEL_PREFETCH_ORDER: PanelKind[] = ['status', 'calls', 'communities', 'channels']
/** Gap between tasks so prefetch never competes with chat traffic. */
export const PANEL_PREFETCH_STAGGER_MS = 400
/** Skip a panel whose cache is this fresh (panel already loaded it). */
export const PANEL_PREFETCH_FRESH_MS = 60_000

export interface PrefetchPanelDataDeps {
  dataSaver?: boolean
  connection?: ConnectionLike
  staggerMs?: number
  /** Injectable for tests; defaults to the real API-backed tasks. */
  tasks?: Partial<Record<PanelKind, (userId: number) => Promise<void>>>
  sleep?: (ms: number) => Promise<void>
  isCurrentUser?: (userId: number) => boolean
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function prefetchStatus(userId: number): Promise<void> {
  const r: any = await statusApi.feed()
  if (!r?.success) return
  const feed = { my_status: [], recent: [], viewed: [], muted: [], ...r.data }
  // my/archive are best-effort, same as StatusPanel.load.
  let myFull: any[] = getPanelCache<any>('status', userId)?.myFull ?? []
  let archive: any[] = getPanelCache<any>('status', userId)?.archive ?? []
  try {
    const m: any = await statusApi.my()
    if (m?.success) myFull = m.data || []
  } catch { /* feed copy still shows */ }
  try {
    const a: any = await statusApi.archive()
    if (a?.success) archive = a.data || []
  } catch { /* archive is optional */ }
  setPanelCache('status', userId, { feed, myFull, archive })
}

async function prefetchCalls(userId: number): Promise<void> {
  const r: any = await callsApi.history()
  if (r?.success) setPanelCache('calls', userId, Array.isArray(r.data) ? r.data : [])
}

async function prefetchCommunities(userId: number): Promise<void> {
  // Dynamic import keeps the normalizer out of the main bundle; it is
  // the same module CommunitiesPanel renders from.
  const { parseCommunityExList } = await import('./communityEx')
  const r: any = await communityApi.list()
  if (!r?.success) return
  // Phase 52: malformed success payload must not poison the cache
  // with a fake empty list; keep whatever good rows are cached.
  const lists = parseCommunityExList(r.data)
  if (!lists) return
  let discover = getPanelCache<any>('communities', userId)?.discover ?? []
  try {
    const d: any = await communityApi.discover()
    if (d?.success) discover = parseCommunityExList(d.data) ?? discover
  } catch { /* Discover tab loads on open instead */ }
  setPanelCache('communities', userId, { lists, discover })
}

async function prefetchChannels(userId: number): Promise<void> {
  const { normalizeChannels } = await import('./channels')
  const r: any = await channelApi.list()
  if (!r?.success) return
  // Same muted merge ChannelsPanel.load does (normalizer strips it).
  const mutedById = new Map<number, boolean>(
    (Array.isArray(r.data) ? r.data : []).map((row: any) => [Number(row?.id), row?.muted === true]),
  )
  const channels = normalizeChannels(r.data).map((c) => ({ ...c, muted: mutedById.get(c.id) === true }))
  setPanelCache('channels', userId, { channels })
}

const DEFAULT_TASKS: Record<PanelKind, (userId: number) => Promise<void>> = {
  status: prefetchStatus,
  calls: prefetchCalls,
  communities: prefetchCommunities,
  channels: prefetchChannels,
}

/**
 * Run the staggered prefetch now (the scheduler below defers to idle).
 * Resolves with the panels actually fetched; gated/fresh panels and
 * failures are skipped silently.
 */
export async function prefetchPanelData(
  userId: number | null | undefined,
  deps: PrefetchPanelDataDeps = {},
): Promise<PanelKind[]> {
  if (userId == null) return []
  if (deps.dataSaver) return []
  if (!shouldIdlePrefetch(deps.connection)) return []
  const isCurrentUser = deps.isCurrentUser
    ?? ((id: number) => useAuthStore.getState().user?.id === id)
  const sleep = deps.sleep ?? defaultSleep
  const stagger = deps.staggerMs ?? PANEL_PREFETCH_STAGGER_MS
  const done: PanelKind[] = []
  for (const kind of PANEL_PREFETCH_ORDER) {
    if (!isCurrentUser(userId)) break
    const age = panelCacheAge(kind, userId)
    if (age != null && age < PANEL_PREFETCH_FRESH_MS) continue
    if (done.length > 0 && stagger > 0) await sleep(stagger)
    if (!isCurrentUser(userId)) break
    try {
      await (deps.tasks?.[kind] ?? DEFAULT_TASKS[kind])(userId)
      done.push(kind)
    } catch { /* silent: panel loads normally on open */ }
  }
  return done
}

let scheduledForUser: number | null = null

/**
 * Schedule the one-time (per account) idle prefetch. Safe to call on
 * every render/effect: only the first call per user schedules. Returns
 * a cancel function; cancelling before it runs re-arms scheduling.
 * A gated call (data saver / 2G / no user) does not consume the slot,
 * so turning Data Saver off later can still schedule.
 */
export function schedulePanelDataPrefetch(
  userId: number | null | undefined,
  deps: PrefetchPanelDataDeps = {},
): () => void {
  if (typeof window === 'undefined' || userId == null) return () => {}
  if (scheduledForUser === userId) return () => {}
  if (deps.dataSaver || !shouldIdlePrefetch(deps.connection)) return () => {}
  scheduledForUser = userId
  let cancelled = false
  const run = () => {
    if (cancelled) return
    void prefetchPanelData(userId, deps)
  }
  const ric = (window as any).requestIdleCallback as
    | ((cb: () => void, opts?: { timeout: number }) => number)
    | undefined
  if (typeof ric === 'function') {
    const handle = ric(run, { timeout: 5000 })
    return () => {
      cancelled = true
      if (scheduledForUser === userId) scheduledForUser = null
      ;(window as any).cancelIdleCallback?.(handle)
    }
  }
  // Safari / jsdom fallback: a plain delay still keeps prefetch well
  // after first paint and the chat list load.
  const handle = window.setTimeout(run, 2500)
  return () => {
    cancelled = true
    if (scheduledForUser === userId) scheduledForUser = null
    window.clearTimeout(handle)
  }
}

/** Test hook: forget the one-time scheduling slot. */
export function resetPanelDataPrefetchSchedule(): void {
  scheduledForUser = null
}
