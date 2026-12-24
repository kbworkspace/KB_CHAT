/**
 * Phase 32 (part B) — Notifications / Saved / Highlights / Broadcast
 * premium redesign + functional fixes, against mocked API contracts:
 * notification search/filter/grouping + honest mark-all, saved search +
 * unsave-only-on-success, highlights search + direct view, broadcast
 * search + rename + send confirmation naming the real recipient count.
 * Also pins the shared phase32-panels.css contract (glass 20px cards,
 * light theme, bounded scroll, 44px targets, focus ring, reduced
 * motion) so the redesign cannot silently regress to plain rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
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

import { NotificationPanel } from '../NotificationPanel'
import { SavedMessagesPanel } from '../SavedMessagesPanel'
import { HighlightsPanel } from '../HighlightsPanel'
import { BroadcastPanel } from '../BroadcastPanel'
import { extendedApi, savedApi, statusApi, broadcastApi } from '../../services/api'
import { useChatStore } from '../../store/chat'
import { useAuthStore } from '../../store/auth'

const markRead = (extendedApi as any).markNotificationsRead
const sList = (savedApi as any).list
const sUnsave = (savedApi as any).unsave
const hl = (statusApi as any).highlights
const bList = (broadcastApi as any).list
const bRename = (broadcastApi as any).rename
const bSend = (broadcastApi as any).send

let host: HTMLDivElement
let root: Root

function render(el: React.ReactElement) {
  act(() => { root.render(el) })
}
function setField(el: HTMLInputElement, v: string) {
  act(() => {
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function click(el: Element) {
  await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
const byLabel = (label: string) => host.querySelector(`button[aria-label="${label}"]`)!

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'me', display_name: 'Me', avatar_url: null } as any })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  useChatStore.setState({ conversations: [] as any, loadingConvs: false })
})

function conv(id: number, over: any = {}) {
  return {
    id, title: `Chat ${id}`, is_group: false, unread_count: 2, avatar_url: null,
    last_message: { id: id * 10, content: `hello ${id}`, created_at: new Date().toISOString(), message_type: 'text' },
    ...over,
  }
}

describe('Phase 32 NotificationPanel', () => {
  it('groups Today/Earlier, filters groups, searches, opens per item', async () => {
    const old = new Date(Date.now() - 3 * 864e5).toISOString()
    useChatStore.setState({
      conversations: [
        conv(1, { title: 'Asha' }),
        conv(2, { title: 'Family', is_group: true, unread_count: 5, last_message: { id: 20, content: 'dinner?', created_at: old, message_type: 'text' } }),
        conv(3, { title: 'Read chat', unread_count: 0 }),
      ] as any,
      loadingConvs: false,
    })
    const onSelect = vi.fn()
    render(React.createElement(NotificationPanel, { onClose: () => {}, onSelect }))
    expect(host.textContent).toContain('Today')
    expect(host.textContent).toContain('Earlier')
    expect(host.textContent).toContain('7 unread in 2 chats')
    expect(host.textContent).not.toContain('Read chat')
    // No fake per-item dismiss: backend has no such record.
    expect(host.querySelector('button[aria-label*="Dismiss"]')).toBeNull()
    await click(Array.from(host.querySelectorAll('button')).find((b) => b.textContent!.startsWith('Groups'))!)
    expect(host.textContent).toContain('Family')
    expect(host.textContent).not.toContain('Asha')
    await click(Array.from(host.querySelectorAll('button')).find((b) => b.textContent!.startsWith('All'))!)
    setField(host.querySelector('input[aria-label="Search notifications"]') as HTMLInputElement, 'dinner')
    expect(host.textContent).toContain('Family')
    expect(host.textContent).not.toContain('Asha')
    await click(byLabel('Open Family, 5 unread'))
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  it('mark all read: success:false is an error, not a silent pass', async () => {
    useChatStore.setState({ conversations: [conv(1)] as any, loadingConvs: false })
    markRead.mockResolvedValue({ success: false })
    render(React.createElement(NotificationPanel, { onClose: () => {}, onSelect: () => {} }))
    await click(Array.from(host.querySelectorAll('button')).find((b) => b.textContent!.includes('Mark all as read'))!)
    // Phase 34: confirmed first, naming the real counts.
    expect(host.textContent).toContain('Mark all as read?')
    await click(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Mark all read')!)
    expect(host.textContent).toContain('Could not mark as read. Try again.')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
  })

  it('honest empty state', () => {
    useChatStore.setState({ conversations: [] as any, loadingConvs: false })
    render(React.createElement(NotificationPanel, { onClose: () => {}, onSelect: () => {} }))
    expect(host.textContent).toContain('No new notifications')
    expect(host.textContent).toContain("You're all caught up!")
  })
})

describe('Phase 32 SavedMessagesPanel', () => {
  const row = (id: number, over: any = {}) => ({
    id, message_id: id * 10, content: `saved body ${id}`, sender_username: 'bob',
    sender_display_name: 'Bob', conversation_id: 9,
    created_at: new Date().toISOString(), saved_at: new Date().toISOString(), ...over,
  })

  it('searches, jumps with both ids, unsaves only after API success', async () => {
    sList.mockResolvedValue({ success: true, data: [row(1), row(2, { content: 'train ticket' })] })
    sUnsave.mockResolvedValue({ success: false })
    const onJump = vi.fn()
    render(React.createElement(SavedMessagesPanel, {
      onClose: () => {}, onJump, conversations: [{ id: 9, title: 'Hiking' }],
    }))
    await act(async () => {})
    setField(host.querySelector('input[aria-label="Search saved messages"]') as HTMLInputElement, 'train')
    expect(host.textContent).toContain('train ticket')
    expect(host.textContent).not.toContain('saved body 1')
    await click(byLabel('Open saved message from Bob in Hiking'))
    expect(onJump).toHaveBeenCalledWith(9, 20)
    // Phase 34: unsave is confirmed first. Failed unsave keeps the row.
    const confirmRemove = async () => {
      await click(Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Remove')!)
    }
    await click(byLabel('Remove saved message from Bob'))
    expect(sUnsave).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Remove from saved?')
    await confirmRemove()
    expect(sUnsave).toHaveBeenCalledWith(20)
    expect(host.textContent).toContain('train ticket')
    sUnsave.mockResolvedValue({ success: true, data: null })
    await click(byLabel('Remove saved message from Bob'))
    await confirmRemove()
    expect(host.textContent).not.toContain('train ticket')
  })

  it('media/deleted rows get honest labels, not blank bodies', async () => {
    sList.mockResolvedValue({
      success: true,
      data: [row(1, { content: '', message_type: 'image' }), row(2, { content: 'x', is_deleted: true })],
    })
    render(React.createElement(SavedMessagesPanel, { onClose: () => {}, onJump: () => {}, conversations: [] }))
    await act(async () => {})
    expect(host.textContent).toContain('Image message')
    expect(host.textContent).toContain('Message deleted')
  })
})

describe('Phase 32 HighlightsPanel', () => {
  const highlight = (id: number, over: any = {}) => ({
    id, title: `Trip ${id}`, cover: null, status_count: 1,
    created_at: new Date().toISOString(),
    statuses: [{ id: 1000 + id, user_id: 7, content: 'beach day', media_type: 'text', media_url: null, created_at: new Date().toISOString() }],
    ...over,
  })

  it('searches and views directly from the card', async () => {
    hl.list.mockResolvedValue({ success: true, data: [highlight(1), highlight(2, { title: 'Food' })] })
    const onViewer = vi.fn()
    render(React.createElement(HighlightsPanel, { onClose: () => {}, onViewer }))
    await act(async () => {})
    setField(host.querySelector('input[aria-label="Search highlights"]') as HTMLInputElement, 'food')
    expect(host.textContent).toContain('Food')
    expect(host.textContent).not.toContain('Trip 1')
    await click(byLabel('View highlight Food'))
    expect(onViewer).toHaveBeenCalledTimes(1)
    expect(onViewer.mock.calls[0][1]).toBe(0)
    expect(onViewer.mock.calls[0][0][0].display_name).toBe('Me')
  })

  it('text cover is not rendered as an image URL', async () => {
    hl.list.mockResolvedValue({ success: true, data: [highlight(1, { cover: 'beach day text' })] })
    render(React.createElement(HighlightsPanel, { onClose: () => {}, onViewer: () => {} }))
    await act(async () => {})
    expect(host.querySelector('img[src="beach day text"]')).toBeNull()
  })

  it('delete confirmation names the highlight, Cancel first', async () => {
    hl.list.mockResolvedValue({ success: true, data: [highlight(1)] })
    hl.delete.mockResolvedValue({ success: true, data: null })
    render(React.createElement(HighlightsPanel, { onClose: () => {}, onViewer: () => {} }))
    await act(async () => {})
    await click(byLabel('Delete highlight Trip 1'))
    expect(host.textContent).toContain('"Trip 1"')
    expect(document.activeElement?.textContent).toBe('Cancel')
    await click(host.querySelector('.confirm-danger')!)
    expect(hl.delete).toHaveBeenCalledWith(1)
  })
})

describe('Phase 32 BroadcastPanel', () => {
  const blist = (id: number, over: any = {}) => ({
    id, name: `Family ${id}`, member_ids: [2, 3], member_count: 2,
    created_at: new Date().toISOString(), ...over,
  })

  it('searches lists and renames through the real endpoint contract', async () => {
    bList.mockResolvedValue({ success: true, data: [blist(1), blist(2, { name: 'Work' })] })
    bRename.mockResolvedValue({ success: true, data: blist(1, { name: 'Home' }) })
    render(React.createElement(BroadcastPanel, { onClose: () => {} }))
    await act(async () => {})
    setField(host.querySelector('input[aria-label="Search broadcast lists"]') as HTMLInputElement, 'family')
    expect(host.textContent).toContain('Family 1')
    expect(host.textContent).not.toContain('Work')
    await click(byLabel('Rename broadcast list Family 1'))
    setField(host.querySelector('#broadcast-rename-1') as HTMLInputElement, 'Home')
    await click(byLabel('Save name for Family 1'))
    expect(bRename).toHaveBeenCalledWith(1, 'Home')
    expect(host.textContent).toContain('Home')
    expect(host.textContent).toContain('Broadcast list renamed')
  })

  it('send is confirmed first, naming list + real recipient count', async () => {
    bList.mockResolvedValue({ success: true, data: [blist(1)] })
    bSend.mockResolvedValue({ success: true, data: { sent_to: [2, 3], sent: [] } })
    render(React.createElement(BroadcastPanel, { onClose: () => {} }))
    await act(async () => {})
    setField(host.querySelector('#broadcast-draft-1') as HTMLInputElement, 'hello all')
    await click(byLabel('Send broadcast to Family 1'))
    // Nothing sent until the confirmation is accepted.
    expect(bSend).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Send this broadcast?')
    expect(host.textContent).toContain('2 people in "Family 1"')
    expect(document.activeElement?.textContent).toBe('Cancel')
    await click(host.querySelector('.confirm-primary')!)
    expect(bSend).toHaveBeenCalledWith(1, 'hello all')
    expect(host.textContent).toContain('Sent to 2 chats')
  })

  it('zero-member list cannot send and says why', async () => {
    bList.mockResolvedValue({ success: true, data: [blist(1, { member_ids: [], member_count: 0 })] })
    render(React.createElement(BroadcastPanel, { onClose: () => {} }))
    await act(async () => {})
    setField(host.querySelector('#broadcast-draft-1') as HTMLInputElement, 'hi')
    expect((byLabel('Send broadcast to Family 1') as HTMLButtonElement).disabled).toBe(true)
    expect(host.textContent).toContain('Add people to this list before sending.')
  })
})

describe('Phase 32 panels stylesheet contract', () => {
  const css = readFileSync(join(process.cwd(), 'src/components/phase32-panels.css'), 'utf8')
  it('glass 20px cards, aurora/gold, light theme, bounded 100dvh scroll', () => {
    expect(css).toContain('border-radius: 20px')
    expect(css).toContain('--kz-gold')
    expect(css).toContain('html[data-theme="light"] .kz32-panel')
    expect(css).toContain('max-height: 100dvh')
    expect(css).toContain('overscroll-behavior: contain')
    expect(css).toContain('min-height: 0')
  })
  it('44px targets, focus ring, reduced motion', () => {
    expect(css).toContain('width: 44px; height: 44px')
    expect(css).toContain(':focus-visible')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('data-reduce-motion')
  })
  it('all four panels import the shared stylesheet and use kz32-panel', () => {
    for (const f of ['NotificationPanel.tsx', 'SavedMessagesPanel.tsx', 'HighlightsPanel.tsx', 'BroadcastPanel.tsx']) {
      const src = readFileSync(join(process.cwd(), 'src/components', f), 'utf8')
      expect(src).toContain("import './phase32-panels.css'")
      expect(src).toContain('kz32-panel')
    }
  })
})
