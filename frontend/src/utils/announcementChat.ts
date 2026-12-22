/**
 * Phase 22 — WhatsApp-style announcement chat helpers.
 *
 * Pure functions that turn the announcement thread (chronological,
 * newest last, legacy 📢 rows included) into chat-stream entries:
 * date separator pills plus bubbles grouped by consecutive sender,
 * the way a group chat reads. No fake state: grouping and labels
 * come only from the real rows.
 */

export interface AnnouncementLike {
  id: number | string
  announcement_id?: number | null
  kind?: string
  text?: string
  sender_id?: number | null
  created_at?: string | null
  is_pinned?: boolean
  [key: string]: any
}

export type AnnouncementEntry<T extends AnnouncementLike = AnnouncementLike> =
  | { type: 'date'; key: string; label: string }
  | {
      type: 'message'
      key: string
      item: T
      mine: boolean
      /** First bubble of a consecutive-sender run (shows sender name). */
      groupStart: boolean
      /** Last bubble of a run (shows the avatar, WhatsApp-style). */
      groupEnd: boolean
      timeLabel: string
    }

/** Parse an API timestamp; naive values are UTC (backend convention). */
export function parseAnnouncementDate(iso?: string | null): Date | null {
  if (!iso) return null
  const d = new Date(/z$/i.test(iso) || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`)
  return Number.isNaN(d.getTime()) ? null : d
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function announcementDateLabel(iso: string | null | undefined, now = new Date()): string {
  const d = parseAnnouncementDate(iso)
  if (!d) return ''
  if (sameDay(d, now)) return 'Today'
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (sameDay(d, yesterday)) return 'Yesterday'
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const }),
  })
}

export function announcementTimeLabel(iso?: string | null): string {
  const d = parseAnnouncementDate(iso)
  if (!d) return ''
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** Consecutive bubbles from one sender group together within this gap. */
export const ANNOUNCEMENT_GROUP_GAP_MS = 5 * 60 * 1000

/**
 * Build chat entries from a chronological thread. Input order is
 * preserved (the API already returns newest last, pinned flagged —
 * pinned items stay in place like a real chat, the pinned banner
 * points at them instead of reordering history).
 */
export function buildAnnouncementEntries<T extends AnnouncementLike>(
  items: T[],
  myId: number | null | undefined,
  now = new Date(),
): AnnouncementEntry<T>[] {
  const entries: AnnouncementEntry<T>[] = []
  let lastDayKey: string | null = null
  items.forEach((item, i) => {
    const d = parseAnnouncementDate(item.created_at)
    const dayKey = d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : 'unknown'
    if (dayKey !== lastDayKey) {
      lastDayKey = dayKey
      const label = announcementDateLabel(item.created_at, now)
      if (label) entries.push({ type: 'date', key: `date-${dayKey}-${i}`, label })
    }
    const prev = items[i - 1]
    const next = items[i + 1]
    const groupedWith = (other?: T) => {
      if (!other || other.sender_id == null || item.sender_id == null) return false
      if (other.sender_id !== item.sender_id) return false
      const od = parseAnnouncementDate(other.created_at)
      if (!d || !od || !sameDay(d, od)) return false
      return Math.abs(d.getTime() - od.getTime()) <= ANNOUNCEMENT_GROUP_GAP_MS
    }
    entries.push({
      type: 'message',
      key: `ann-${item.id}`,
      item,
      mine: myId != null && item.sender_id === myId,
      groupStart: !groupedWith(prev),
      groupEnd: !groupedWith(next),
      timeLabel: announcementTimeLabel(item.created_at),
    })
  })
  return entries
}

/** Pinned announcements in chronological order, for the pinned banner. */
export function pinnedAnnouncements<T extends AnnouncementLike>(items: T[]): T[] {
  return items.filter((a) => a.is_pinned && a.kind === 'announcement' && a.announcement_id != null)
}
