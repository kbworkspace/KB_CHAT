/**
 * Phase 28 pure helpers for Contact/Group info + user profiles.
 * Kept side-effect free so the chip logic is unit-testable.
 */

export type MuteDuration = '1h' | '8h' | '24h' | '7d'

export const MUTE_OPTIONS: { id: 'off' | MuteDuration | 'always'; label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: '1h', label: '1 hour' },
  { id: '8h', label: '8 hours' },
  { id: '24h', label: '24 hours' },
  { id: '7d', label: '7 days' },
  { id: 'always', label: 'Always' },
]

const MUTE_HOURS: Record<MuteDuration, number> = { '1h': 1, '8h': 8, '24h': 24, '7d': 168 }

/**
 * Which mute chip is active for a conversation's stored state.
 * A timed mute only counts while muted_until is still in the future;
 * an expired timestamp with is_muted set is treated as "always" only
 * when there is no timestamp at all — expired means effectively off
 * (the backend stops silencing once the deadline passes).
 */
export function activeMuteOption(
  isMuted: boolean | null | undefined,
  mutedUntil: string | null | undefined,
  now: Date = new Date(),
): 'off' | MuteDuration | 'always' {
  if (!isMuted) return 'off'
  if (!mutedUntil) return 'always'
  const until = new Date(mutedUntil).getTime()
  if (Number.isNaN(until) || until <= now.getTime()) return 'off'
  const remainingHours = (until - now.getTime()) / 3_600_000
  // Smallest chip that still covers the remaining time (with a small
  // grace so a fresh "1h" mute doesn't read as "8h" a second later).
  for (const id of ['1h', '8h', '24h', '7d'] as MuteDuration[]) {
    if (remainingHours <= MUTE_HOURS[id] + 0.05) return id
  }
  return 'always'
}

export function muteUntilLabel(mutedUntil: string | null | undefined): string | null {
  if (!mutedUntil) return null
  const d = new Date(mutedUntil)
  if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return null
  return `Muted until ${d.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })}`
}

/** Backend DISAPPEARING_CHOICES: 24h / 7d / 90d only (no 1h). */
export const DISAPPEARING_OPTIONS: { seconds: number | null; label: string }[] = [
  { seconds: null, label: 'Off' },
  { seconds: 86400, label: '24 hours' },
  { seconds: 604800, label: '7 days' },
  { seconds: 7776000, label: '90 days' },
]

export function joinedLabel(createdAt: string | null | undefined): string | null {
  if (!createdAt) return null
  const d = new Date(createdAt)
  if (Number.isNaN(d.getTime())) return null
  return `Joined ${d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}`
}
