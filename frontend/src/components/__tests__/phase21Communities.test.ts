/**
 * Phase 21 Communities section: categories/tags/rules, invite entry,
 * join approval states, roster with pending approvals, announcement
 * reactions/pin, mute/report surfaces, utils helpers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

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
import { communityApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'
import {
  communityInitials, communityTheme, parseTags, validateTags,
} from '../../utils/communities'

const api = communityApi as any
let host: HTMLDivElement
let root: Root

const mine = {
  id: 1, name: 'Study Hub', description: 'Notes', owner_id: 7,
  is_public: true, role: 'owner', joined: true, member_count: 3, group_count: 0,
  category: 'Study', tags: ['exams', 'notes'], rules: 'Be kind.',
  avatar_url: null, cover_url: null, avatar_theme: 'ocean', join_mode: 'approval',
  muted: false, pending_count: 1, invite_code: 'code123',
  invite_expires_at: null, invite_max_uses: null, invite_uses: 0,
  created_at: '2026-12-01T00:00:00Z', groups: [],
}
const pub = {
  id: 5, name: 'Chess Circle', description: 'Weekly boards', owner_id: 8,
  is_public: true, role: null, joined: false, member_count: 3, group_count: 1,
  category: 'Gaming', tags: ['chess'], join_mode: 'approval',
  created_at: '2026-12-02T00:00:00Z', groups: [],
}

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
function setValue(el: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'me', display_name: 'Me' } as any })
  api.list.mockResolvedValue({ success: true, data: [mine] })
  api.discover.mockResolvedValue({ success: true, data: [pub] })
  api.announcements.mockResolvedValue({
    success: true,
    data: [{
      id: 11, announcement_id: 11, kind: 'announcement', text: 'Exam Friday',
      sender_id: 7, sender_display_name: 'Me', is_pinned: true, is_edited: false,
      reactions: [{ emoji: '❤️', count: 2, mine: false }], groups: [],
      created_at: '2026-12-22T10:00:00Z',
    }],
  })
  api.members.mockResolvedValue({
    success: true,
    data: {
      total: 2,
      members: [
        { user_id: 7, username: 'me', display_name: 'Me', avatar_url: null, role: 'owner', is_online: true },
        { user_id: 8, username: 'mem', display_name: 'Mem', avatar_url: null, role: 'member', is_online: false },
      ],
      pending: [
        { user_id: 9, username: 'new', display_name: 'New Person', avatar_url: null, role: 'pending' },
      ],
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 21 utils', () => {
  it('tags parse/validate like the backend', () => {
    expect(parseTags('Exams, #notes, exams')).toEqual(['exams', 'notes'])
    expect(validateTags(['a', 'b'])).toBeNull()
    expect(validateTags(Array.from({ length: 9 }, (_, i) => String(i)))).toContain('8 tags')
    expect(validateTags(['x'.repeat(25)])).toContain('24')
  })
  it('initials + deterministic theme fallback', () => {
    expect(communityInitials('Study Hub')).toBe('SH')
    expect(communityInitials('Chess')).toBe('CH')
    expect(communityTheme({ avatar_theme: 'ocean', name: 'X' })).toBe('ocean')
    expect(communityTheme({ avatar_theme: null, name: 'Study Hub' }))
      .toBe(communityTheme({ avatar_theme: null, name: 'Study Hub' }))
  })
})

describe('Phase 21 Communities panel', () => {
  it('card shows category/tags/pending requests; detail shows rules + pinned + reactions', async () => {
    render(); await settle()
    expect(host.textContent).toContain('Study')
    expect(host.textContent).toContain('#exams')
    expect(host.textContent).toContain('1 request')
    click(host.querySelector('[aria-label="Open Study Hub"]')!); await settle()
    expect(host.textContent).toContain('Pinned announcement')
    expect(host.textContent).toContain('❤️ 2')
    click(buttonWith('About')); await settle()
    expect(host.textContent).toContain('Community rules')
    expect(host.textContent).toContain('Be kind.')
    expect(host.textContent).toContain('Invite link')
    expect(host.textContent).toContain('/community-invite/code123')
  })

  it('members tab loads complete roster and approves pending request', async () => {
    api.approveMember.mockResolvedValue({ success: true, data: { ...mine, pending_count: 0 } })
    render(); await settle()
    click(host.querySelector('[aria-label="Open Study Hub"]')!); await settle()
    click(buttonWith('Members')); await settle()
    expect(api.members).toHaveBeenCalledWith(1, '')
    expect(host.textContent).toContain('Join requests')
    expect(host.textContent).toContain('New Person')
    expect(host.textContent).toContain('Make admin')
    click(buttonWith('Approve')); await settle()
    expect(api.approveMember).toHaveBeenCalledWith(1, 9)
  })

  it('discover category chip + sort + approval join + invite entry', async () => {
    api.join.mockResolvedValue({
      success: true,
      data: { ...pub, role: 'pending', joined: false },
    })
    render(); await settle()
    click(buttonWith('Discover'))
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    await settle()
    expect(host.textContent).toContain('Approval')
    expect(buttonWith('Request to join Chess Circle')).toBeTruthy()
    click(buttonWith('Gaming'))
    await act(async () => { await new Promise((r) => setTimeout(r, 350)) })
    await settle()
    expect(api.discover).toHaveBeenCalledWith('', { category: 'Gaming', sort: 'newest' })
    click(buttonWith('Most members'))
    await act(async () => { await new Promise((r) => setTimeout(r, 350)) })
    await settle()
    expect(api.discover).toHaveBeenCalledWith('', { category: 'Gaming', sort: 'members' })
    click(buttonWith('Request to join Chess Circle')); await settle()
    expect(api.join).toHaveBeenCalledWith(5)
    expect(host.textContent).toContain('Request sent')
    // Invite entry accepts a full link and extracts the code.
    api.joinInvite.mockResolvedValue({ success: true, data: { ...mine, id: 6, name: 'Secret Club', role: 'member', owner_id: 8 } })
    const input = host.querySelector('input[aria-label="Invite link or code"]') as HTMLInputElement
    setValue(input, 'https://kb-chat-1.onrender.com/community-invite/abc123')
    click(buttonWith('Join with invite')); await settle()
    expect(api.joinInvite).toHaveBeenCalledWith('abc123')
  })

  it('source contracts: QR local, no trending, light-theme CSS present', () => {
    const panel = readFileSync(join(__dirname, '../CommunitiesPanel.tsx'), 'utf8')
    const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    expect(panel).toContain("import('uqr')")
    expect(panel).not.toContain('api.qrserver')
    expect(panel).not.toContain('>Trending<')
    expect(css).toContain('Phase 21 Communities')
    expect(css).toContain('html[data-theme="light"] .communities-chip')
  })
})
