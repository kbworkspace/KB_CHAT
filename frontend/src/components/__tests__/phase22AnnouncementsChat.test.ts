/**
 * Phase 22 — WhatsApp-style announcement chat: chronological bubbles
 * with date pills + sender grouping, pinned banner, per-bubble menu
 * (reactions/pin/edit/delete), admin composer vs member bar,
 * sending/failed retry, legacy read-only, live WS refresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

const wsHandlers: Record<string, Set<(p: any) => void>> = {}
vi.mock('../../services/websocket', () => ({
  default: {
    on: vi.fn((type: string, fn: any) => {
      ;(wsHandlers[type] ||= new Set()).add(fn)
      return () => wsHandlers[type]?.delete(fn)
    }),
    off: vi.fn((type: string, fn: any) => wsHandlers[type]?.delete(fn)),
    isConnected: vi.fn(() => true),
  },
}))
vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  communityApi: {
    list: vi.fn(), discover: vi.fn(), join: vi.fn(), leave: vi.fn(),
    create: vi.fn(), update: vi.fn(), remove: vi.fn(),
    addGroup: vi.fn(), removeGroup: vi.fn(),
    announce: vi.fn(), announcements: vi.fn(),
    members: vi.fn(), approveMember: vi.fn(), rejectMember: vi.fn(),
    setMemberRole: vi.fn(), removeMember: vi.fn(), transfer: vi.fn(),
    createInvite: vi.fn(), revokeInvite: vi.fn(), detail: vi.fn(),
    joinInvite: vi.fn(), mute: vi.fn(), report: vi.fn(),
    editAnnouncement: vi.fn(), deleteAnnouncement: vi.fn(),
    pinAnnouncement: vi.fn(), reactAnnouncement: vi.fn(),
  },
  blockApi: { block: vi.fn() },
  uploadApi: { upload: vi.fn() },
}))

import { CommunitiesPanel } from '../CommunitiesPanel'
import { communityApi, uploadApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'
import wsService from '../../services/websocket'
import {
  announcementDateLabel,
  buildAnnouncementEntries,
  pinnedAnnouncements,
} from '../../utils/announcementChat'

const api = communityApi as any
let host: HTMLDivElement
let root: Root

const community = {
  id: 1, name: 'Study Hub', description: 'Notes', owner_id: 7,
  is_public: false, role: 'owner', joined: true, member_count: 3, group_count: 1,
  category: 'Study', tags: [], rules: null, avatar_url: null, cover_url: null,
  avatar_theme: 'ocean', join_mode: 'open', muted: false, pending_count: 0,
  invite_code: null, created_at: '2026-12-01T00:00:00Z',
  groups: [{ id: 9, title: 'kb', avatar_url: null, member_count: 3 }],
}
const ann = (over: any = {}) => ({
  id: 11, announcement_id: 11, kind: 'announcement', text: 'Exam Friday',
  sender_id: 8, sender_display_name: 'Asha', sender_username: 'asha',
  sender_avatar: null, is_pinned: false, is_edited: false,
  reactions: [], groups: ['kb'], media_url: null, media_type: null,
  created_at: new Date().toISOString(), ...over,
})

function render() {
  act(() => {
    root.render(React.createElement(CommunitiesPanel, {
      onClose: vi.fn(), conversations: [], onOpenChat: vi.fn(),
    }))
  })
}
async function settle() { await act(async () => {}); await act(async () => {}) }
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
function buttonWith(text: string) {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!
}
async function openHub() {
  render(); await settle()
  click(host.querySelector('[aria-label="Open Study Hub"]')!)
  await settle()
}

beforeEach(() => {
  vi.resetAllMocks()
  for (const k of Object.keys(wsHandlers)) delete wsHandlers[k]
  // resetAllMocks wipes factory implementations; restore WS registry.
  ;(wsService.on as any).mockImplementation((type: string, fn: any) => {
    ;(wsHandlers[type] ||= new Set()).add(fn)
    return () => wsHandlers[type]?.delete(fn)
  })
  ;(wsService.off as any).mockImplementation((type: string, fn: any) => wsHandlers[type]?.delete(fn))
  localStorage.clear()
  if (!window.HTMLElement.prototype.scrollTo) (window.HTMLElement.prototype as any).scrollTo = vi.fn()
  ;(window.HTMLElement.prototype as any).scrollIntoView = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'me', display_name: 'Me' } as any })
  api.list.mockResolvedValue({ success: true, data: [community] })
  api.discover.mockResolvedValue({ success: true, data: [] })
  api.announcements.mockResolvedValue({ success: true, data: [ann()] })
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('Phase 22 announcement chat utils', () => {
  const now = new Date('2026-12-22T18:00:00')
  it('date labels: Today / Yesterday / date', () => {
    expect(announcementDateLabel('2026-12-22T10:00:00', now)).toBe('Today')
    expect(announcementDateLabel('2026-12-21T10:00:00', now)).toBe('Yesterday')
    expect(announcementDateLabel('2026-12-01T10:00:00', now)).toContain('Dec')
    expect(announcementDateLabel(null, now)).toBe('')
  })
  it('groups consecutive sender bubbles and inserts date pills chronologically', () => {
    const items = [
      ann({ id: 1, announcement_id: 1, created_at: '2026-12-21T10:00:00', is_pinned: true }),
      ann({ id: 2, announcement_id: 2, created_at: '2026-12-22T10:00:00' }),
      ann({ id: 3, announcement_id: 3, created_at: '2026-12-22T10:02:00' }),
      ann({ id: 4, announcement_id: 4, sender_id: 7, created_at: '2026-12-22T10:03:00' }),
      ann({ id: 5, announcement_id: 5, created_at: '2026-12-22T11:30:00' }),
    ]
    const entries = buildAnnouncementEntries(items, 7, now)
    expect(entries.filter((e) => e.type === 'date').map((e: any) => e.label))
      .toEqual(['Yesterday', 'Today'])
    const msgs = entries.filter((e) => e.type === 'message') as any[]
    // Pinned stays in chronological place, not reordered to the end.
    expect(msgs.map((m) => m.item.id)).toEqual([1, 2, 3, 4, 5])
    expect(msgs[1].groupStart).toBe(true)
    expect(msgs[1].groupEnd).toBe(false)
    expect(msgs[2].groupStart).toBe(false)
    expect(msgs[2].groupEnd).toBe(true)
    expect(msgs[3].mine).toBe(true)
    // Same sender after a long gap starts a new group.
    expect(msgs[4].groupStart).toBe(true)
    expect(pinnedAnnouncements(items).map((a) => a.id)).toEqual([1])
  })
})

describe('Phase 22 announcement chat panel', () => {
  it('renders date pill, grouped sender name once, avatar, admin composer', async () => {
    const t = Date.now()
    api.announcements.mockResolvedValue({
      success: true,
      data: [
        ann({ id: 11, announcement_id: 11, text: 'First', created_at: new Date(t - 120000).toISOString() }),
        ann({ id: 12, announcement_id: 12, text: 'Second', created_at: new Date(t - 60000).toISOString() }),
      ],
    })
    await openHub()
    const thread = host.querySelector('[aria-label="Announcement thread"]')!
    expect(thread.textContent).toContain('Today')
    expect(thread.textContent).toContain('First')
    expect(thread.textContent).toContain('Second')
    // Phase 22.1 wide cards: sender header row inside every bubble.
    expect(thread.querySelectorAll('.communities-bubble-head')).toHaveLength(2)
    expect(thread.querySelectorAll('.communities-bubble-sender')).toHaveLength(2)
    expect(thread.querySelector('.communities-bubble-handle')!.textContent).toBe('@asha')
    expect(thread.querySelector('.communities-avatar-chat')).not.toBeNull()
    expect(host.querySelector('textarea[aria-label="Write an announcement"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Send announcement"]')).not.toBeNull()
  })

  it('member sees the admin-only bar instead of a composer', async () => {
    useAuthStore.setState({ user: { id: 8, username: 'asha', display_name: 'Asha' } as any })
    api.list.mockResolvedValue({
      success: true,
      data: [{ ...community, role: 'member', owner_id: 7 }],
    })
    await openHub()
    expect(host.textContent).toContain('You can react to announcements, but only community admins can send them.')
    expect(host.querySelector('textarea[aria-label="Write an announcement"]')).toBeNull()
  })

  it('pinned banner jumps to the pinned bubble', async () => {
    api.announcements.mockResolvedValue({
      success: true,
      data: [ann({ is_pinned: true }), ann({ id: 12, announcement_id: 12, text: 'Later' })],
    })
    await openHub()
    const banner = host.querySelector('.communities-pinned-banner') as HTMLElement
    expect(banner).not.toBeNull()
    expect(banner.textContent).toContain('Pinned announcement')
    expect(banner.textContent).toContain('Exam Friday')
    click(banner)
    expect((window.HTMLElement.prototype as any).scrollIntoView).toHaveBeenCalled()
    expect(host.querySelector('.communities-bubble-highlight')).not.toBeNull()
  })

  it('bubble menu reacts, Escape closes it and returns focus', async () => {
    api.reactAnnouncement.mockResolvedValue({ success: true })
    await openHub()
    const menuBtn = host.querySelector('[data-ann-menu-btn="11"]') as HTMLElement
    click(menuBtn); await settle()
    const menu = host.querySelector('.communities-ann-menu')
    expect(menu).not.toBeNull()
    click(menu!.querySelector('button[aria-label="React ❤️"]')!)
    await settle()
    expect(api.reactAnnouncement).toHaveBeenCalledWith(1, 11, '❤️')
    // Reopen, then Escape closes only the menu (detail stays open).
    click(host.querySelector('[data-ann-menu-btn="11"]')!); await settle()
    expect(host.querySelector('.communities-ann-menu')).not.toBeNull()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(host.querySelector('.communities-ann-menu')).toBeNull()
    expect(host.querySelector('[aria-label="Announcement thread"]')).not.toBeNull()
  })

  it('reaction chips toggle directly', async () => {
    api.reactAnnouncement.mockResolvedValue({ success: true })
    api.announcements.mockResolvedValue({
      success: true,
      data: [ann({ reactions: [{ emoji: '❤️', count: 2, mine: true }] })],
    })
    await openHub()
    const chip = host.querySelector('.communities-react-chip') as HTMLElement
    expect(chip.textContent).toContain('❤️ 2')
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    click(chip); await settle()
    expect(api.reactAnnouncement).toHaveBeenCalledWith(1, 11, '❤️')
  })

  it('delete asks a named confirmation with Cancel focused', async () => {
    await openHub()
    click(host.querySelector('[data-ann-menu-btn="11"]')!); await settle()
    click(buttonWith('Delete')); await settle()
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Delete this announcement?')
    expect(dialog.textContent).toContain('Exam Friday')
    const cancel = Array.from(dialog.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Cancel')!
    expect(document.activeElement).toBe(cancel)
    click(cancel); await settle()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(api.deleteAnnouncement).not.toHaveBeenCalled()
  })

  it('failed send stays as a failed bubble with retry', async () => {
    api.announce.mockRejectedValueOnce(new Error('offline'))
    await openHub()
    const ta = host.querySelector('textarea[aria-label="Write an announcement"]') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(ta, 'Hello all')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector('button[aria-label="Send announcement"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await settle()
    expect(host.textContent).toContain('Not sent')
    expect(host.textContent).toContain('Hello all')
    api.announce.mockResolvedValue({ success: true, data: { reached: [], notified_members: 0 } })
    click(buttonWith('Retry')); await settle()
    expect(api.announce).toHaveBeenCalledTimes(2)
    expect(host.textContent).not.toContain('Not sent')
  })

  it('legacy announcements are read-only with no menu', async () => {
    api.announcements.mockResolvedValue({
      success: true,
      data: [ann({ id: 'legacy-5', announcement_id: null, kind: 'legacy', text: 'Old news' })],
    })
    await openHub()
    expect(host.textContent).toContain('Old news')
    expect(host.querySelector('[data-ann-menu-btn]')).toBeNull()
  })

  it('live WS announcement refreshes the open thread', async () => {
    await openHub()
    expect(api.announcements).toHaveBeenCalledTimes(1)
    api.announcements.mockResolvedValue({
      success: true,
      data: [ann(), ann({ id: 12, announcement_id: 12, text: 'Just landed' })],
    })
    await act(async () => {
      wsHandlers['community.announcement']?.forEach((fn) => fn({ community_id: 1 }))
    })
    await settle()
    expect(api.announcements).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('Just landed')
    // Events for other communities do not refresh.
    await act(async () => {
      wsHandlers['community.announcement']?.forEach((fn) => fn({ community_id: 99 }))
    })
    expect(api.announcements).toHaveBeenCalledTimes(2)
  })

  it('Phase 22.1: timestamp sits inside the bubble (own, other, image)', async () => {
    const t = Date.now()
    api.announcements.mockResolvedValue({
      success: true,
      data: [
        ann({ id: 11, announcement_id: 11, text: 'hello guys', created_at: new Date(t - 180000).toISOString() }),
        ann({
          id: 12, announcement_id: 12, sender_id: 7, sender_display_name: 'Me',
          text: 'Mine', created_at: new Date(t - 120000).toISOString(),
          reactions: [{ emoji: '👍', count: 1, mine: false }],
        }),
        ann({
          id: 13, announcement_id: 13, text: 'With photo',
          media_url: 'https://example.com/p.jpg', media_type: 'image',
          created_at: new Date(t - 60000).toISOString(),
        }),
      ],
    })
    await openHub()
    const bubbles = host.querySelectorAll('.communities-annchat .communities-bubble')
    expect(bubbles).toHaveLength(3)
    bubbles.forEach((bubble) => {
      const meta = bubble.querySelector(':scope > .communities-bubble-meta')
      expect(meta).not.toBeNull()
      expect(meta!.querySelector('time')!.textContent).toMatch(/\d{1,2}:\d{2}/)
    })
    // Image bubble: media, caption and meta all inside the same bubble.
    const imgBubble = bubbles[2]
    expect(imgBubble.querySelector('img.communities-ann-media')).not.toBeNull()
    expect(imgBubble.querySelector('.communities-bubble-text')!.textContent).toBe('With photo')
    // Reaction chips flow inside the bubble, after the meta row.
    const ownBubble = bubbles[1]
    const meta = ownBubble.querySelector('.communities-bubble-meta')!
    const chips = ownBubble.querySelector('.communities-bubble-reactions')!
    expect(meta.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // CSS contract: no float escape — flex column bubble, in-flow meta.
    const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    const fix = css.slice(css.indexOf('Phase 22.1'))
    expect(fix).toMatch(/\.communities-annchat \.communities-bubble \{\s*display: flex; flex-direction: column;/)
    expect(fix).toMatch(/\.communities-bubble-meta \{\s*float: none; align-self: flex-end;/)
    expect(fix).toMatch(/\.communities-bubble-meta time \{\s*display: inline;/)
  })

  it('Phase 22.1: real announcement menu is always visible and opens the reaction picker', async () => {
    await openHub()
    const menuBtn = host.querySelector('[data-ann-menu-btn="11"]') as HTMLElement
    expect(menuBtn).not.toBeNull()
    expect(menuBtn.closest('.communities-bubble')!.classList.contains('communities-bubble-has-menu')).toBe(true)
    // Chevron must not be hover-only: base opacity is visible on
    // hover-capable and touch screens alike.
    const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    const fix = css.slice(css.indexOf('Phase 22.1'))
    expect(fix).toMatch(/\.communities-bubble-menu-btn \{\s*opacity: \.72;/)
    expect(fix).toMatch(/@media \(hover: none\) \{\s*\.communities-annchat \.communities-bubble-menu-btn \{ opacity: \.72; \}/)
    click(menuBtn); await settle()
    const picker = host.querySelector('.communities-ann-menu-reactions')
    expect(picker).not.toBeNull()
    expect(picker!.querySelectorAll('button')).toHaveLength(5)
  })

  it('Phase 22.1: legacy-only thread is honest — no reaction promise, tagged bubble', async () => {
    api.announcements.mockResolvedValue({
      success: true,
      data: [ann({
        id: 'legacy-5', announcement_id: null, kind: 'legacy', text: 'hello guys',
        created_at: '2026-12-19T22:47:00',
      })],
    })
    await openHub()
    expect(host.textContent).toContain('reactions open on new announcements')
    expect(host.textContent).not.toContain('everyone can react')
    expect(host.querySelector('[data-ann-menu-btn]')).toBeNull()
    const bubble = host.querySelector('.communities-bubble-legacy-item')!
    expect(bubble.querySelector('.communities-bubble-legacy-tag')!.textContent)
      .toBe('Earlier announcement')
    // Legacy timestamp is inside its bubble too.
    expect(bubble.querySelector(':scope > .communities-bubble-meta time')).not.toBeNull()
  })

  it('Phase 22.1: mixed thread keeps the reaction promise for real announcements', async () => {
    api.announcements.mockResolvedValue({
      success: true,
      data: [
        ann({ id: 'legacy-5', announcement_id: null, kind: 'legacy', text: 'Old', created_at: '2026-12-19T22:47:00' }),
        ann({ id: 11, announcement_id: 11, text: 'New' }),
      ],
    })
    await openHub()
    expect(host.textContent).toContain('everyone can react')
    expect(host.querySelector('[data-ann-menu-btn="11"]')).not.toBeNull()
    expect(host.querySelectorAll('.communities-bubble-legacy-tag')).toHaveLength(1)
  })

  it('Phase 22.1: document announcement renders a file card with download', async () => {
    api.announcements.mockResolvedValue({
      success: true,
      data: [ann({
        text: 'Marks sheet', media_url: 'https://cdn.example.com/marks.xlsx',
        media_type: 'file', media_name: 'marks.xlsx', media_size: 20480,
      })],
    })
    await openHub()
    const card = host.querySelector('a.communities-ann-file') as HTMLAnchorElement
    expect(card).not.toBeNull()
    expect(card.textContent).toContain('marks.xlsx')
    expect(card.textContent).toContain('20 KB')
    expect(card.textContent).toContain('XLSX')
    expect(card.getAttribute('href')).toBe('https://cdn.example.com/marks.xlsx')
    expect(card.getAttribute('aria-label')).toBe('Download marks.xlsx')
    // In place in community Home — no separate announcements page.
    expect(host.querySelector('.communities-annpage')).toBeNull()
    expect(host.querySelector('[data-ann-open]')).toBeNull()
  })

  it('Phase 22.1: admin can attach a document and send it as file media', async () => {
    ;(uploadApi.upload as any).mockResolvedValue({
      success: true, data: { cloudinary_url: 'https://cdn.example.com/notes.pdf' },
    })
    api.announce.mockResolvedValue({ success: true, data: { reached: [], notified_members: 0 } })
    await openHub()
    const input = host.querySelector(
      'input[aria-label="Attach image or document to announcement"]',
    ) as HTMLInputElement
    expect(input).not.toBeNull()
    expect(input.getAttribute('accept')).toContain('.xlsx')
    expect(input.getAttribute('accept')).toContain('.pdf')
    const file = new File(['x'.repeat(1024)], 'notes.pdf', { type: 'application/pdf' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(uploadApi.upload).toHaveBeenCalledWith(file)
    expect(host.querySelector('.communities-ann-media-preview')!.textContent).toContain('notes.pdf')
    const ta = host.querySelector('textarea[aria-label="Write an announcement"]') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(ta, 'Notes attached')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector('button[aria-label="Send announcement"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await settle()
    expect(api.announce).toHaveBeenCalledWith(1, 'Notes attached', {
      media_url: 'https://cdn.example.com/notes.pdf',
      media_type: 'file', media_name: 'notes.pdf', media_size: 1024,
    })
  })

  it('Phase 22.2: phone scroll model — no nested scroll trap', () => {
    const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    const block = css.slice(css.indexOf('Phase 22.2 — announcements must not trap'))
    expect(block).toContain('@media (max-width: 820px), (hover: none) and (pointer: coarse)')
    // Stream flows at natural height; the page scrolls as one.
    expect(block).toMatch(/\.communities-annchat \{[^}]*height: auto/)
    expect(block).toMatch(/\.communities-annchat-thread \{[^}]*overflow: visible/)
    expect(block).toMatch(/\.communities-annchat-thread \{[^}]*max-height: none/)
    // No overscroll containment anywhere in the final model, and
    // vertical pans are always allowed to scroll.
    expect(block).toContain('overscroll-behavior: auto')
    expect(block).not.toContain('overscroll-behavior: contain')
    expect(block).toContain('touch-action: pan-y')
    // Pinned banner + jump button stick within the flowing area.
    expect(block).toMatch(/\.communities-pinned-banner \{[^}]*position: sticky/)
    expect(block).toMatch(/\.communities-annchat-jump \{[^}]*position: sticky/)
  })

  it('source contracts: chat CSS, swatch shrink fix, light theme', () => {
    const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    expect(css).toContain('Phase 22 — WhatsApp-style announcement chat')
    expect(css).toContain('.communities-annchat-thread')
    expect(css).toContain('.communities-pinned-banner')
    expect(css).toContain('html[data-theme="light"] .communities-annchat')
    expect(css).toMatch(/\.communities-theme-row \{[^}]*min-width: 0/)
  })
})
