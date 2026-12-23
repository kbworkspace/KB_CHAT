/**
 * Settings search matching (Phase 26.1 fix, extracted Phase 27 so it is
 * unit-testable): every whitespace-separated word of the query must
 * appear somewhere in the haystack — the whole phrase need not appear
 * contiguously. "Group notifications" and "Export my data" found
 * nothing under whole-phrase matching (live re-check 2026-12-23).
 */
export function settingsSearchMatches(query: string, haystackParts: Array<string | null | undefined>): boolean {
  const terms = (query || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return true
  const haystack = haystackParts.filter(Boolean).join(' ').toLowerCase()
  return terms.every((term) => haystack.includes(term))
}
