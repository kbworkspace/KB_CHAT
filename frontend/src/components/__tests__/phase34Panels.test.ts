/**
 * Phase 34 — Leaderboard/Broadcast/Highlights/Notifications/Saved.
 * Pins the root-cause fixes: leaderboard inside the sheet (never
 * fixed), no podium for a tied top, real gap-to-next, search toolbars
 * always visible (empty included), saved tabs, notification
 * Today/Yesterday/Earlier + chip counts, broadcast empty+create state,
 * and Escape closing inner layers before the panel.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
  usersApi: { leaderboard: vi.fn(), setLeaderboardHidden: vi.fn() },
  extendedApi: { markNotificationsRead: vi.fn() },
  savedApi: { list: vi.fn(), save: vi.fn(), unsave: vi.fn() },
  statusApi: {
    my: vi.fn(),
    highlights: { list: vi.fn(), create: vi.fn(), addItem: vi.fn(), removeItem: vi.fn(), delete: vi.fn() },
  },
  broadcastApi: {
    list: vi.fn(), create: vi.fn(), remove: vi.fn(), rename: vi.fn(), send: vi.fn(),
    members: vi.fn(), addMember: vi.fn(), removeMember: vi.fn(),
  },
  msgApi: { receipts: vi.fn() },
}))

import { Leaderboard } from '../Leaderboard'
import { NotificationPanel } from '../NotificationPanel'
import { SavedMessagesPanel } from '../SavedMessagesPanel'
import { HighlightsPanel } from '../HighlightsPanel'
import { BroadcastPanel } from '../BroadcastPanel'
import { usersApi, savedApi, statusApi, broadcastApi } from '../../services/api'
import { useChatStore } from '../../store/chat'
import { useAuthStore } from '../../store/auth'

const lb = (usersApi as any).leaderboard
const sList = (savedApi as any).list
const hlList = (statusApi as any).highlights.list
const bList = (broadcastApi as any).list

let host: HTMLDivElement
let root: Root
const render = (el: React.ReactElement) => act(() => { root.render(el) })
const flush = async () => { await act(async () => {}); await act(async () => {}) }
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
const escape = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
const searchInput = (label: string) => host.querySelector(`input[aria-label="${label}"]`)

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 1, username: 'me', display_name: 'Me', avatar_url: null } as any })
  useChatStore.setState({ conversations: [] as any, loadingConvs: false })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

const lbRow = (rank: number, id: number, name: string, count: number, me = false) => ({
  rank, user_id: id, username: name.toLowerCase(), display_name: name,
  avatar_url: null, is_online: false, message_count: count, reaction_count: 0,
  count, is_current_user: me,
})

describe('Phase 34 Leaderboard', () => {
  it('renders inside the sheet, not fixed over the whole screen', async () => {
    lb.mockResolvedValue({ success: true, data: {
      users: [lbRow(1, 2, 'Alice', 30), lbRow(2, 3, 'Bob', 20), lbRow(3, 4, 'Cara', 10), lbRow(4, 1, 'Me', 5, true)],
      me: { rank: 4, message_count: 5, reaction_count: 0, count: 5, hidden: false }, total_ranked: 4,
    } })
    render(React.createElement(Leaderboard, { onClose: () => {} }))
    await flush()
    const panel = host.querySelector('.kz34-lb')!
    expect(panel).toBeTruthy()
    expect(panel.className).not.toContain('fixed')
    expect(host.querySelector('[aria-label="Top 3"]')).toBeTruthy()
    // Real gap: 10 - 5 + 1 = 6 more to pass Cara at #3.
    expect(host.textContent).toContain('6 more to reach #3')
    expect(searchInput('Search leaderboard')).toBeTruthy()
  })

  it('tied top gets honest rows, no fake podium', async () => {
    lb.mockResolvedValue({ success: true, data: {
      users: [lbRow(1, 2, 'Alice', 30), lbRow(1, 3, 'Bob', 30), lbRow(3, 1, 'Me', 10, true)],
      me: { rank: 3, message_count: 10, reaction_count: 0, count: 10, hidden: false }, total_ranked: 3,
    } })
    render(React.createElement(Leaderboard, { onClose: () => {} }))
    await flush()
    expect(host.querySelector('[aria-label="Top 3"]')).toBeNull()
    expect(host.textContent).toContain('Tied at the top')
    expect(host.textContent).toContain('#1')
    expect(host.textContent).toContain('Alice')
    expect(host.textContent).toContain('Bob')
  })

  it('empty state still shows search and filters', async () => {
    lb.mockResolvedValue({ success: true, data: {
      users: [], me: { rank: null, message_count: 0, reaction_count: 0, count: 0, hidden: false }, total_ranked: 0,
    } })
    render(React.createElement(Leaderboard, { onClose: () => {} }))
    await flush()
    expect(host.textContent).toContain('No one ranked yet')
    expect(searchInput('Search leaderboard')).toBeTruthy()
  })
})

describe('Phase 34 panels: search always visible', () => {
  it('notifications empty: search + chips with real zero counts', () => {
    render(React.createElement(NotificationPanel, { onClose: () => {}, onSelect: () => {} }))
    expect(searchInput('Search notifications')).toBeTruthy()
    expect(host.textContent).toContain('No new notifications')
    const chips = Array.from(host.querySelectorAll('.kz32-chip')).map((c) => c.textContent)
    expect(chips).toEqual(['All0', 'Groups0', 'Direct0'])
  })

  it('notifications group Today / Yesterday / Earlier', () => {
    const at = (days: number) => new Date(Date.now() - days * 864e5).toISOString()
    const conv = (id: number, title: string, when: string, over: any = {}) => ({
      id, title, is_group: false, unread_count: 1, avatar_url: null,
      last_message: { id, content: 'hi', created_at: when, message_type: 'text' }, ...over,
    })
    useChatStore.setState({ conversations: [
      conv(1, 'TodayChat', at(0)), conv(2, 'YdayChat', at(1)), conv(3, 'OldChat', at(5), { is_muted: true }),
    ] as any, loadingConvs: false })
    render(React.createElement(NotificationPanel, { onClose: () => {}, onSelect: () => {} }))
    expect(host.textContent).toContain('Today')
    expect(host.textContent).toContain('Yesterday')
    expect(host.textContent).toContain('Earlier')
    expect(host.textContent).toContain('Muted')
  })

  it('saved empty: search + tabs; populated tabs classify text/media/links', async () => {
    sList.mockResolvedValue({ success: true, data: [] })
    render(React.createElement(SavedMessagesPanel, { onClose: () => {}, onJump: () => {}, conversations: [] }))
    await flush()
    expect(searchInput('Search saved messages')).toBeTruthy()
    expect(host.textContent).toContain('No saved messages yet')

    const row = (id: number, over: any) => ({
      id, message_id: id * 10, conversation_id: 9, sender_display_name: 'Bob',
      sender_username: 'bob', created_at: new Date().toISOString(),
      saved_at: new Date().toISOString(), is_deleted: false, ...over,
    })
    sList.mockResolvedValue({ success: true, data: [
      row(1, { content: 'plain note', message_type: 'text' }),
      row(2, { content: '', message_type: 'image' }),
      row(3, { content: 'see https://example.com/x', message_type: 'text' }),
    ] })
    render(React.createElement(SavedMessagesPanel, { key: 'populated', onClose: () => {}, onJump: () => {}, conversations: [] }))
    await flush()
    const chip = (label: string) => Array.from(host.querySelectorAll('.kz32-chip')).find((c) => c.textContent!.startsWith(label))!
    expect(chip('All').textContent).toBe('All3')
    expect(chip('Media').textContent).toBe('Media1')
    expect(chip('Links').textContent).toBe('Links1')
    await click(chip('Media'))
    expect(host.textContent).toContain('Image message')
    expect(host.textContent).not.toContain('plain note')
    // Escape resets tab/search instead of closing the panel.
    escape()
    expect(host.textContent).toContain('plain note')
  })

  it('highlights empty: search visible above the empty state', async () => {
    hlList.mockResolvedValue({ success: true, data: [] })
    render(React.createElement(HighlightsPanel, { onClose: () => {}, onViewer: () => {} }))
    await flush()
    expect(searchInput('Search highlights')).toBeTruthy()
    expect(host.textContent).toContain('No highlights yet')
  })

  it('broadcast empty: search visible; opening create shows no fake no-match', async () => {
    bList.mockResolvedValue({ success: true, data: [] })
    render(React.createElement(BroadcastPanel, { onClose: () => {} }))
    await flush()
    expect(searchInput('Search broadcast lists')).toBeTruthy()
    expect(host.textContent).toContain('No broadcast lists yet')
    await click(host.querySelector('button[aria-label="New broadcast list"]')!)
    expect(host.textContent).not.toContain('Nothing matches')
    expect(host.textContent).toContain('People (@usernames)')
    // Escape closes the create form first.
    escape()
    expect(host.textContent).not.toContain('People (@usernames)')
    expect(host.textContent).toContain('No broadcast lists yet')
  })
})

describe('Phase 34 CSS contract', () => {
  it('toolbar + in-sheet leaderboard rules exist', () => {
    const css = readFileSync(join(__dirname, '..', 'phase34-panels.css'), 'utf8')
    expect(css).toContain('.kz34-toolbar')
    expect(css).toContain('.kz34-lb')
    expect(css).not.toMatch(/\.kz34-lb\s*\{[^}]*position:\s*fixed/)
    expect(css).toContain('html[data-theme="light"] .kz34-lb')
    expect(css).toContain('@media (forced-colors: active)')
  })
})
