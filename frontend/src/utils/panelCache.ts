// Phase 46: one session cache for the four nav panels (Status / Calls /
// Communities / Channels), keyed by account. Panels seed their initial
// state from here so first open paints instantly, write through on every
// successful load/mutation, and still refresh silently on open. The idle
// prefetcher (utils/prefetchPanelData) fills the same entries after chat
// load, before the user ever taps a tab. This replaces the per-panel
// module variables (Phase 42.1) that prefetch code could not reach
// without importing the code-split panel chunks.
//
// Shapes (normalized rows, exactly what each panel renders):
//   status:      { feed, myFull, archive }
//   calls:       CallHistoryItem[]
//   communities: { lists, discover }
//   channels:    { channels }

export type PanelKind = 'status' | 'calls' | 'communities' | 'channels'

export interface PanelCacheEntry<T = any> {
  userId: number | null
  data: T
  at: number
}

const entries = new Map<PanelKind, PanelCacheEntry>()

/** Cached data for this account, or null (absent / another account's). */
export function getPanelCache<T = any>(kind: PanelKind, userId: number | null | undefined): T | null {
  const entry = entries.get(kind)
  if (!entry || entry.userId !== (userId ?? null)) return null
  return entry.data as T
}

export function setPanelCache<T = any>(kind: PanelKind, userId: number | null | undefined, data: T): void {
  entries.set(kind, { userId: userId ?? null, data, at: Date.now() })
}

/** Age of this account's entry in ms, or null when absent/foreign. */
export function panelCacheAge(kind: PanelKind, userId: number | null | undefined): number | null {
  const entry = entries.get(kind)
  if (!entry || entry.userId !== (userId ?? null)) return null
  return Date.now() - entry.at
}

export function clearPanelCache(kind?: PanelKind): void {
  if (kind) entries.delete(kind)
  else entries.clear()
}
