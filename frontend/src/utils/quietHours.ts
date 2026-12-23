/**
 * Phase 26 — client mirror of backend/app/utils/notifications.py.
 * The server gates offline push; this gates in-app sound/vibration/popup
 * with the identical rules so a category or quiet-hours choice behaves
 * the same whether the app is open or closed.
 */
export type NotifCategory = 'message' | 'group' | 'mention' | 'channel' | 'community' | 'status' | 'call'

export interface NotifPrefs {
  is_muted: boolean
  message_notifications: boolean
  notif_groups: boolean
  notif_channels: boolean
  notif_communities: boolean
  notif_status: boolean
  notif_calls: boolean
  notif_mentions: boolean
  quiet_hours_enabled: boolean
  quiet_start: string
  quiet_end: string
}

const CATEGORY_FIELDS: Partial<Record<NotifCategory, keyof NotifPrefs>> = {
  group: 'notif_groups',
  channel: 'notif_channels',
  community: 'notif_communities',
  status: 'notif_status',
  call: 'notif_calls',
  mention: 'notif_mentions',
}

function minutes(hhmm: string, fallback: number): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '')
  if (!m) return fallback
  const h = Number(m[1]); const min = Number(m[2])
  return h <= 23 && min <= 59 ? h * 60 + min : fallback
}

export function inQuietHours(prefs: NotifPrefs, now: Date = new Date()): boolean {
  if (!prefs.quiet_hours_enabled) return false
  const start = minutes(prefs.quiet_start, 22 * 60)
  const end = minutes(prefs.quiet_end, 7 * 60)
  if (start === end) return false
  const cur = now.getHours() * 60 + now.getMinutes()
  return start < end ? cur >= start && cur < end : cur >= start || cur < end
}

export function categoryAllowed(prefs: NotifPrefs, category: NotifCategory, now: Date = new Date()): boolean {
  if (prefs.is_muted) return false
  if ((category === 'message' || category === 'group' || category === 'mention') && !prefs.message_notifications) return false
  const field = CATEGORY_FIELDS[category]
  if (field && prefs[field] === false) return false
  if (category !== 'call' && inQuietHours(prefs, now)) return false
  return true
}

/** Device UTC offset in minutes east of UTC (IST = +330), sent to the
 * server with quiet hours so offline push uses the same local window. */
export function deviceUtcOffsetMinutes(): number {
  return -new Date().getTimezoneOffset()
}
