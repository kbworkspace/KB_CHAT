/**
 * Phase 27 Chat: unread divider logic, in-chat search highlight,
 * reminders API-first fallback, settings search phrases.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'

const mocks = vi.hoisted(() => ({
  token: null as string | null,
  create: vi.fn(),
  list: vi.fn(),
  cancel: vi.fn(),
}))
vi.mock('../../services/session', () => ({
  getAccessToken: () => mocks.token,
}))
vi.mock('../../services/api', () => ({
  remindersApi: {
    create: (...a: any[]) => mocks.create(...a),
    list: (...a: any[]) => mocks.list(...a),
    cancel: (...a: any[]) => mocks.cancel(...a),
  },
}))

import { computeUnreadDivider, unreadDividerLabel } from '../../utils/unreadDivider'
import { highlightSegments } from '../../utils/searchHighlight'
import { settingsSearchMatches } from '../../utils/settingsSearch'
import {
  scheduleMessageReminder,
  listReminders,
  listServerReminders,
  cancelServerReminder,
} from '../../utils/reminders'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const msg = (id: number, sender_id = 2, is_deleted = false) => ({ id, sender_id, is_deleted })

describe('phase27 unread divider', () => {
  it('places divider at first unread after the cursor, count from snapshot', () => {
    const d = computeUnreadDivider(
      { convId: 9, count: 2, lastReadMessageId: 10 },
      [msg(9), msg(10), msg(11), msg(12, 1), msg(13)],
      1,
      false,
    )
    expect(d).toEqual({ firstUnreadId: 11, count: 2 })
    expect(unreadDividerLabel(2)).toBe('2 unread messages')
    expect(unreadDividerLabel(1)).toBe('1 unread message')
  })

  it('no divider when nothing unread / no snapshot', () => {
    expect(computeUnreadDivider(null, [msg(1)], 1, false)).toBeNull()
    expect(
      computeUnreadDivider({ convId: 9, count: 0, lastReadMessageId: 5 }, [msg(6)], 1, false),
    ).toBeNull()
  })

  it('own and deleted messages are not first-unread (backend definition)', () => {
    const d = computeUnreadDivider(
      { convId: 9, count: 1, lastReadMessageId: 10 },
      [msg(10), msg(11, 1), msg(12, 2, true), msg(13)],
      1,
      false,
    )
    expect(d?.firstUnreadId).toBe(13)
  })

  it('no fake divider when unread may be older than the loaded window', () => {
    // Cursor before window + older pages exist: first loaded unread is
    // not provably the first unread.
    expect(
      computeUnreadDivider(
        { convId: 9, count: 40, lastReadMessageId: 3 },
        [msg(50), msg(51)],
        1,
        true,
      ),
    ).toBeNull()
    // Never-read + older pages: same.
    expect(
      computeUnreadDivider(
        { convId: 9, count: 40, lastReadMessageId: null },
        [msg(50)],
        1,
        true,
      ),
    ).toBeNull()
    // Cursor inside window: provable even with older pages.
    expect(
      computeUnreadDivider(
        { convId: 9, count: 1, lastReadMessageId: 50 },
        [msg(50), msg(51)],
        1,
        true,
      ),
    ).toEqual({ firstUnreadId: 51, count: 1 })
    // Complete window (no older): never-read divider at first non-own.
    expect(
      computeUnreadDivider(
        { convId: 9, count: 2, lastReadMessageId: null },
        [msg(1, 1), msg(2), msg(3)],
        1,
        false,
      ),
    ).toEqual({ firstUnreadId: 2, count: 2 })
  })

  it('snapshot is taken before mark-read and divider renders in ChatView', () => {
    const store = read('../../store/chat.ts')
    expect(store).toContain('unreadSnapshot')
    expect(store.indexOf('Snapshot unread BEFORE markRead')).toBeLessThan(
      store.indexOf('get().markRead(id, last.id)'),
    )
    const view = read('../ChatView.tsx')
    expect(view).toContain('computeUnreadDivider')
    expect(view).toContain('unreadDividerLabel(unreadDivider.count)')
    expect(view).toContain('role="separator"')
    // Chat home untouched by this phase.
    expect(read('../ChatSidebar.tsx')).not.toContain('unreadDivider')
  })
})

describe('phase27 search highlight', () => {
  it('highlights every term, case-insensitive', () => {
    const segs = highlightSegments('Hello brave new Hello world', 'hello world')
    expect(segs.filter((s) => s.match).map((s) => s.text)).toEqual([
      'Hello',
      'Hello',
      'world',
    ])
    expect(segs.map((s) => s.text).join('')).toBe('Hello brave new Hello world')
  })

  it('regex characters in the query match literally', () => {
    const segs = highlightSegments('price a+b (now) vs aab', 'a+b (now)')
    expect(segs.filter((s) => s.match).map((s) => s.text)).toEqual(['a+b', '(now)'])
  })

  it('empty query / no match returns one plain segment; ChatView uses <mark>', () => {
    expect(highlightSegments('abc', '')).toEqual([{ text: 'abc', match: false }])
    expect(highlightSegments('abc', 'zzz')).toEqual([{ text: 'abc', match: false }])
    expect(read('../../utils/searchHighlight.tsx')).toContain('<mark')
    expect(read('../ChatView.tsx')).toContain('HighlightedText')
  })
})

describe('phase27 settings search phrases', () => {
  it('"Group notifications" and "Export my data" match via keywords', () => {
    const ws = read('../settings/WhatsAppSettings.tsx')
    // Notifications row: title + keywords carry both words.
    const notifKw = ws.match(/notifications: '(alerts[^']+)'/)?.[1] || ''
    expect(
      settingsSearchMatches('Group notifications', ['Notifications', 'Message, group & call tones', notifKw]),
    ).toBe(true)
    // Chats row keywords carry export/my/data.
    const chatsKw = ws.match(/chats: '(enter[^']+)'/)?.[1] || ''
    expect(settingsSearchMatches('Export my data', ['Chats', '', chatsKw])).toBe(true)
    // Word order does not matter; unrelated words still fail.
    expect(settingsSearchMatches('data export', ['Chats', chatsKw])).toBe(true)
    expect(settingsSearchMatches('export zebra', ['Chats', chatsKw])).toBe(false)
    expect(settingsSearchMatches('', ['anything'])).toBe(true)
  })
})

describe('phase27 reminders API-first with local fallback', () => {
  beforeEach(() => {
    localStorage.clear()
    mocks.token = null
    mocks.create.mockReset()
    mocks.list.mockReset()
    mocks.cancel.mockReset()
  })
  afterEach(() => {
    mocks.token = null
  })

  const input = {
    convId: 9,
    convTitle: 'Hiking Group',
    msg: { id: 42, content: 'bring water', sender_display_name: 'Alice' },
  }

  it('signed in: server reminder, nothing stored locally', async () => {
    mocks.token = 'tok'
    mocks.create.mockResolvedValue({ success: true, data: { id: 7 } })
    const r = await scheduleMessageReminder(input, 'hour')
    expect(r.source).toBe('server')
    expect(r.serverId).toBe(7)
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ conversation_id: 9, message_id: 42, snippet: 'bring water' }),
    )
    expect(listReminders()).toEqual([])
  })

  it('API failure falls back to the local store', async () => {
    mocks.token = 'tok'
    mocks.create.mockRejectedValue(new Error('offline'))
    const r = await scheduleMessageReminder(input, 'hour')
    expect(r.source).toBeUndefined()
    expect(listReminders().map((x) => x.id)).toContain(r.id)
  })

  it('signed out: local only, API never called', async () => {
    const r = await scheduleMessageReminder(input, 'morning')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(listReminders().map((x) => x.id)).toContain(r.id)
    expect(await listServerReminders()).toEqual([])
    expect(await cancelServerReminder(7)).toBe(false)
  })

  it('server list maps to panel shape; cancel routes to API', async () => {
    mocks.token = 'tok'
    mocks.list.mockResolvedValue({
      success: true,
      data: [
        {
          id: 7,
          conversation_id: 9,
          conv_title: 'Hiking Group',
          sender_name: 'Alice',
          snippet: 'bring water',
          fire_at: new Date(Date.now() + 3600_000).toISOString(),
        },
      ],
    })
    const rows = await listServerReminders()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 's7', source: 'server', serverId: 7, convId: 9 })
    mocks.cancel.mockResolvedValue({ success: true })
    expect(await cancelServerReminder(7)).toBe(true)
    expect(mocks.cancel).toHaveBeenCalledWith(7)
    // Panel merges both sources and labels server rows honestly.
    const panel = read('../RemindersPanel.tsx')
    expect(panel).toContain('listServerReminders')
    expect(panel).toContain('cancelServerReminder')
    expect(panel).toContain('fires even if app is closed')
  })

  it('message menu wires Remind me entry points (not view-once/deleted)', () => {
    const bubble = read('../MessageBubble.tsx')
    expect(bubble).toContain('Remind me in 1 hour')
    expect(bubble).toContain('Remind me at 9 AM')
    expect(bubble).toContain('scheduleMessageReminder')
    expect(bubble).toContain('!(msg as any).view_once')
  })
})
