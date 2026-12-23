import { prettyPreview } from './messageEffects'
import { getAccessToken } from '../services/session'

/**
 * Message reminders ("remind me about this").
 *
 * Phase 27: server-first. When signed in, scheduleMessageReminder posts
 * to /api/reminders so the reminder fires (WS + offline push) even when
 * the app is closed; any failure falls back to the original local store
 * (localStorage, fired by the App ticker). Local reminders already
 * stored keep working exactly as before.
 */

export interface Reminder {
  id: string
  convId: number | null
  convTitle: string
  sender: string
  snippet: string
  fireAt: number
  /** 'server' rows live in /api/reminders; absent/'local' = localStorage. */
  source?: 'server' | 'local'
  serverId?: number
}

const KEY = 'kb_reminders'

function readAll(): Reminder[] {
  try {
    const raw = localStorage.getItem(KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeAll(list: Reminder[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {}
}

function makeId(): string {
  try {
    const b = [...crypto.getRandomValues(new Uint8Array(8))]
      .map((x) => x.toString(16).padStart(2, '0'))
      .join('')
    return `r${Date.now().toString(36)}${b}`
  } catch {
    return `r${Date.now().toString(36)}${Math.floor(Math.random() * 1e6)}`
  }
}

/** Next 9:00 AM local time (today if still upcoming, else tomorrow). */
export function nextNineAM(from = Date.now()): number {
  const d = new Date(from)
  const nine = new Date(d)
  nine.setHours(9, 0, 0, 0)
  if (nine.getTime() <= from) nine.setDate(nine.getDate() + 1)
  return nine.getTime()
}

export function formatFireAt(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (sameDay) return `today at ${time}`
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`
  return `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} at ${time}`
}

export async function ensureNotificationPermission(): Promise<boolean> {
  try {
    if (!('Notification' in window)) return false
    if (Notification.permission === 'granted') return true
    if (Notification.permission === 'denied') return false
    return (await Notification.requestPermission()) === 'granted'
  } catch {
    return false
  }
}

/** Schedule a reminder; returns it for confirmation UI. */
export async function scheduleMessageReminder(
  input: { convId: number | null; convTitle: string; msg: any },
  when: 'hour' | 'morning',
): Promise<Reminder> {
  const fireAt = when === 'hour' ? Date.now() + 3600 * 1000 : nextNineAM()
  const body = (prettyPreview(input.msg?.content) || '').slice(0, 100) || '[attachment]'
  const r: Reminder = {
    id: makeId(),
    convId: input.convId,
    convTitle: input.convTitle || 'Chat',
    sender: input.msg?.sender_display_name || input.msg?.sender_username || 'Someone',
    snippet: body,
    fireAt,
  }
  // Server first (survives app close); local fallback on any failure.
  try {
    if (getAccessToken()) {
      const { remindersApi } = await import('../services/api')
      const res: any = await remindersApi.create({
        conversation_id: r.convId,
        message_id: input.msg?.id > 0 ? input.msg.id : null,
        conv_title: r.convTitle,
        sender_name: r.sender,
        snippet: r.snippet,
        fire_at: new Date(r.fireAt).toISOString(),
      })
      if (res?.success && res.data?.id) {
        void ensureNotificationPermission()
        return { ...r, id: `s${res.data.id}`, source: 'server' as const, serverId: res.data.id }
      }
    }
  } catch { /* fall through to local */ }
  const list = readAll()
  list.push(r)
  writeAll(list)
  // Best effort: ask for popup permission now so the reminder can pop later.
  void ensureNotificationPermission()
  return r
}

/** Pending server reminders mapped to the local shape ([] when signed
 *  out or unreachable — the panel then shows local rows only). */
export async function listServerReminders(): Promise<Reminder[]> {
  try {
    if (!getAccessToken()) return []
    const { remindersApi } = await import('../services/api')
    const res: any = await remindersApi.list()
    const rows = Array.isArray(res?.data) ? res.data : []
    return rows.map((x: any) => ({
      id: `s${x.id}`,
      serverId: x.id,
      source: 'server' as const,
      convId: x.conversation_id ?? null,
      convTitle: x.conv_title || 'Chat',
      sender: x.sender_name || 'Someone',
      snippet: x.snippet || '',
      fireAt: x.fire_at ? new Date(x.fire_at).getTime() : 0,
    }))
  } catch {
    return []
  }
}

/** Cancel a server reminder; false when unreachable/already gone. */
export async function cancelServerReminder(serverId: number): Promise<boolean> {
  try {
    if (!getAccessToken()) return false
    const { remindersApi } = await import('../services/api')
    const res: any = await remindersApi.cancel(serverId)
    return res?.success !== false
  } catch {
    return false
  }
}

/** Remove and return all reminders due at `now` (used by the ticker). */
export function popDueReminders(now = Date.now()): Reminder[] {
  const list = readAll()
  const due = list.filter((r) => r.fireAt <= now)
  if (due.length === 0) return []
  writeAll(list.filter((r) => r.fireAt > now))
  return due.sort((a, b) => a.fireAt - b.fireAt)
}

/** Read-only snapshot of pending reminders for the manager UI. */
export function listReminders(): Reminder[] {
  return readAll()
}

/** Cancel one pending reminder; true when something was actually removed. */
export function cancelReminder(id: string): boolean {
  const list = readAll()
  const next = list.filter((r) => r.id !== id)
  if (next.length === list.length) return false
  writeAll(next)
  return true
}
