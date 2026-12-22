// Phase 19 (track A): warm the code-split panel chunks before first tap.
//
// ChatPanels / ChatModals load the heavy sections with React.lazy, so the
// first open of Status/Calls/Communities/Channels would otherwise wait on
// a chunk download. The nav warms the matching chunk on hover/focus/touch
// (intent signals that precede the click), and once the nav has mounted we
// also warm the four nav panels on idle — but only on connections where
// speculative bytes are cheap: never with Data Saver on, never on 2G.
//
// The dynamic import() specifiers here are the exact same modules the
// React.lazy definitions in ChatPanels import, so Vite/Rollup resolve both
// to one shared chunk per panel; prefetching just moves the download
// earlier, it never duplicates code.

export type PrefetchTab = 'chats' | 'status' | 'calls' | 'communities' | 'channels' | 'ai'

type Loader = () => Promise<unknown>

// One loader per nav destination that lives in its own chunk. 'chats' is
// the already-loaded home surface, so it has no loader (no-op prefetch).
// 'ai' routes to the lazy /ai page, so warm that route chunk instead of a
// panel; it is intent-prefetched only, never idle-prefetched.
const LOADERS: Partial<Record<PrefetchTab, Loader>> = {
  status: () => import('../components/StatusPanel'),
  calls: () => import('../components/CallsPanel'),
  communities: () => import('../components/CommunitiesPanel'),
  channels: () => import('../components/ChannelsPanel'),
  ai: () => import('../pages/KBAIPage'),
}

// Panels warmed on idle after the nav mounts. AI is deliberately absent:
// it is a full route the user may never open, so it only warms on intent.
export const IDLE_PREFETCH_TABS: PrefetchTab[] = ['status', 'calls', 'communities', 'channels']

// In-flight / settled prefetch per tab, so repeated hover+focus+touch (and
// both nav variants) trigger a single import. A failed prefetch clears its
// entry so a later intent signal — or the real React.lazy load on click —
// can retry; the failure itself is swallowed here because prefetching must
// never surface an unhandled rejection or block navigation.
const pending = new Map<PrefetchTab, Promise<unknown>>()

export function prefetchNavTab(tab: PrefetchTab): void {
  const load = LOADERS[tab]
  if (!load || pending.has(tab)) return
  let promise: Promise<unknown>
  try {
    promise = load()
  } catch {
    return
  }
  pending.set(tab, promise)
  promise.catch(() => {
    if (pending.get(tab) === promise) pending.delete(tab)
  })
}

// Named per-tab helpers (the nav calls prefetchNavTab; these exist for
// callers/tests that know the destination statically).
export const prefetchStatusPanel = () => prefetchNavTab('status')
export const prefetchCallsPanel = () => prefetchNavTab('calls')
export const prefetchCommunitiesPanel = () => prefetchNavTab('communities')
export const prefetchChannelsPanel = () => prefetchNavTab('channels')
export const prefetchAiPage = () => prefetchNavTab('ai')

export type ConnectionLike = {
  saveData?: boolean
  effectiveType?: string
} | null | undefined

/**
 * Idle prefetch is allowed unless the user asked the browser to save data
 * or the connection is 2G-class ('2g' / 'slow-2g'). Unknown connection
 * (Safari, jsdom, older browsers) counts as allowed: requestIdleCallback
 * already keeps the work off the critical path.
 */
export function shouldIdlePrefetch(connection?: ConnectionLike): boolean {
  const conn = connection === undefined
    ? (typeof navigator !== 'undefined' ? (navigator as any).connection : undefined)
    : connection
  if (!conn) return true
  if (conn.saveData) return false
  const type = String(conn.effectiveType || '').toLowerCase()
  return type !== '2g' && type !== 'slow-2g'
}

let idleScheduled = false

/**
 * Schedule the one-time idle warm-up of the nav panels. Returns a cancel
 * function for unmount. Safe to call from both nav variants: only the
 * first call schedules, and cancelling before it runs re-arms it so a
 * later mount can schedule again.
 */
export function scheduleIdlePanelPrefetch(): () => void {
  if (typeof window === 'undefined' || idleScheduled) return () => {}
  if (!shouldIdlePrefetch()) return () => {}
  idleScheduled = true
  let cancelled = false
  const run = () => {
    if (cancelled) return
    for (const tab of IDLE_PREFETCH_TABS) prefetchNavTab(tab)
  }
  const ric = (window as any).requestIdleCallback as
    | ((cb: () => void, opts?: { timeout: number }) => number)
    | undefined
  if (typeof ric === 'function') {
    const handle = ric(run, { timeout: 3000 })
    return () => {
      cancelled = true
      idleScheduled = false
      ;(window as any).cancelIdleCallback?.(handle)
    }
  }
  // Safari / jsdom fallback: a plain delay still keeps prefetch well after
  // first paint and first interaction.
  const handle = window.setTimeout(run, 2000)
  return () => {
    cancelled = true
    idleScheduled = false
    window.clearTimeout(handle)
  }
}
