/**
 * Settings search matching (Phase 26.1 fix, extracted Phase 27 so it is
 * unit-testable): every whitespace-separated word of the query must
 * appear somewhere in the haystack — the whole phrase need not appear
 * contiguously. "Group notifications" and "Export my data" found
 * nothing under whole-phrase matching (live re-check 2026-12-23).
 *
 * Phase 49: a query term must be a prefix of a haystack word, not any
 * substring — "ai" matched almost every row (via "available", "email"…)
 * and "pin" matched "typing". Prefix keeps "notif" → notifications.
 */
export function settingsSearchMatches(query: string, haystackParts: Array<string | null | undefined>): boolean {
  const terms = (query || '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return true
  const words = haystackParts
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  return terms.every((term) => words.some((w) => w.startsWith(term)))
}
