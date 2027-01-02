/**
 * Phase 52 Communities (local only, awaiting KB push approval):
 * Public->Private privacy fix, malformed-payload honest errors,
 * Delete/Block false-success, invite dead-link, pressed touch.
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
import { communityApi, blockApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'
import { clearPanelCache } from '../../utils/panelCache'
import { parseCommunityExList } from '../../utils/communityEx'

const api = communityApi as any
const block = blockApi as any
let host: HTMLDivElement
let root: Root

const mine = {
  id: 1, name: 'Study Hub', description: 'Notes', owner_id: 7,
  is_public: true, role: 'owner', joined: true, member_count: 3, group_count: 0,
  category: 'Study', tags: ['exams'], rules: 'Be kind.',
  avatar_url: null, cover_url: null, avatar_theme: 'ocean', join_mode: 'approval',
  muted: false, pending_count: 1, invite_code: 'code123',
  invite_expires_at: null, invite_max_uses: null, invite_uses: 0,
  created_at: '2026-12-01T00:00:00Z', groups: [],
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
function buttonsWith(text: string) {
  return Array.from(host.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text)
}
function buttonWith(text: string) {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!
}
async function openDetail() {
  render(); await settle()
  click(host.querySelector('[aria-label="Open Study Hub"]')!); await settle()
}
async function openAbout() {
  await openDetail()
  click(buttonWith('About')); await settle()
}

beforeEach(() => {
  vi.resetAllMocks()
  clearPanelCache()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'me', display_name: 'Me' } as any })
  api.list.mockResolvedValue({ success: true, data: [mine] })
  api.discover.mockResolvedValue({ success: true, data: [] })
  api.announcements.mockResolvedValue({ success: true, data: [] })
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
  clearPanelCache()
})

describe('phase52 privacy: Public -> Private actually saves', () => {
  it('tapping Private sends is_public:false and only then says updated', async () => {
    api.update.mockResolvedValue({ success: true, data: { ...mine, is_public: false } })
    await openAbout()
    click(buttonWith('Edit community')); await settle()
    click(buttonsWith('Private')[0]); await settle()
    click(buttonWith('Save changes')); await settle()
    expect(api.update).toHaveBeenCalledTimes(1)
    expect(api.update.mock.calls[0][0]).toBe(1)
    expect(api.update.mock.calls[0][1]).toEqual(expect.objectContaining({ is_public: false }))
    expect(host.textContent).toContain('Community updated.')
  })

  it('server still reporting public keeps the form open with an honest error', async () => {
    api.update.mockResolvedValue({ success: true, data: { ...mine, is_public: true } })
    await openAbout()
    click(buttonWith('Edit community')); await settle()
    click(buttonsWith('Private')[0]); await settle()
    click(buttonWith('Save changes')); await settle()
    expect(api.update.mock.calls[0][1]).toEqual(expect.objectContaining({ is_public: false }))
    expect(host.textContent).toContain('still public and discoverable')
    expect(host.textContent).not.toContain('Community updated.')
    expect(buttonWith('Save changes')).toBeTruthy()
  })

  it('source: Private tap never resets the initial visibility', () => {
    const panel = readFileSync(join(__dirname, '../CommunitiesPanel.tsx'), 'utf8')
    expect(panel).not.toContain('isPublic: false, initialIsPublic: false')
    expect(panel).toContain('visibilityChanged ? { is_public: form.isPublic }')
  })
})

describe('phase52 malformed success payloads are errors, not fake empty', () => {
  it('parser: non-array is null, real empty array stays empty', () => {
    expect(parseCommunityExList({ oops: true })).toBeNull()
    expect(parseCommunityExList(null)).toBeNull()
    expect(parseCommunityExList('x')).toBeNull()
    expect(parseCommunityExList([])).toEqual([])
    expect(parseCommunityExList([mine])?.[0].name).toBe('Study Hub')
  })

  it('malformed list shows error + Retry, never "No communities yet", retry recovers', async () => {
    api.list.mockResolvedValueOnce({ success: true, data: { oops: true } })
    render(); await settle()
    expect(host.textContent).toContain('Couldn’t load communities')
    expect(host.textContent).not.toContain('No communities yet')
    click(buttonWith('Try again')); await settle()
    expect(host.textContent).toContain('Study Hub')
  })

  it('malformed Discover shows error, never "No public communities yet"', async () => {
    api.discover.mockResolvedValue({ success: true, data: 'broken' })
    render(); await settle()
    click(buttonWith('Discover'))
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    await settle()
    expect(host.textContent).toContain('Couldn’t load Discover')
    expect(host.textContent).not.toContain('No public communities yet')
  })

  it('malformed announcements shows error, never "No announcements yet"', async () => {
    api.announcements.mockResolvedValue({ success: true, data: { broken: 1 } })
    await openDetail()
    expect(host.textContent).toContain('Couldn’t load announcements')
    expect(host.textContent).not.toContain('No announcements yet')
  })

  it('malformed members payload shows error, never "No members yet"', async () => {
    api.members.mockResolvedValue({ success: true, data: { members: 'broken', pending: [] } })
    await openDetail()
    click(buttonWith('Members')); await settle()
    expect(host.textContent).toContain('Couldn’t load the member list')
    expect(host.textContent).not.toContain('No members yet')
  })

  it('prefetch cannot poison the cache with a malformed list', () => {
    const prefetch = readFileSync(join(__dirname, '../../utils/prefetchPanelData.ts'), 'utf8')
    expect(prefetch).toContain('const lists = parseCommunityExList(r.data)')
    expect(prefetch).toContain('if (!lists) return')
    expect(prefetch).toContain('parseCommunityExList(d.data) ?? discover')
  })
})

describe('phase52 Delete / Block false success', () => {
  it('delete on a null response is an error and the community stays', async () => {
    api.remove.mockResolvedValue(null)
    await openAbout()
    click(buttonWith('Delete community')); await settle()
    click(buttonsWith('Delete community').pop()!); await settle()
    expect(host.textContent).toContain('Could not delete this community')
    expect(host.textContent).not.toContain('Deleted “Study Hub”')
    expect(host.textContent).toContain('Study Hub')
  })

  it('block on a malformed response is an error, not "Blocked"', async () => {
    block.block.mockResolvedValue({ data: {} })
    await openDetail()
    click(buttonWith('Members')); await settle()
    click(buttonsWith('Block')[0]); await settle()
    click(buttonsWith('Block').pop()!); await settle()
    expect(host.textContent).toContain('Could not block this person')
    expect(host.textContent).not.toContain('Blocked Mem')
  })
})

describe('phase52 invite link never shows a dead link as ready', () => {
  it('regenerate uses the returned code directly (no detail fetch needed)', async () => {
    api.createInvite.mockResolvedValue({
      success: true,
      data: { code: 'newcode456', expires_at: null, max_uses: null, uses: 0, active: true },
    })
    api.detail.mockRejectedValue(new Error('detail down'))
    await openAbout()
    expect(host.textContent).toContain('/community-invite/code123')
    click(buttonWith('Regenerate link')); await settle()
    click(buttonsWith('Regenerate link').pop()!); await settle()
    expect(host.textContent).toContain('/community-invite/newcode456')
    expect(host.textContent).not.toContain('code123')
    expect(host.textContent).toContain('New invite link ready')
    expect(api.detail).not.toHaveBeenCalled()
  })

  it('regenerate with a malformed response hides the old dead link', async () => {
    api.createInvite.mockResolvedValue({ success: true, data: {} })
    await openAbout()
    click(buttonWith('Regenerate link')); await settle()
    click(buttonsWith('Regenerate link').pop()!); await settle()
    expect(host.textContent).not.toContain('code123')
    expect(host.textContent).not.toContain('New invite link ready')
    expect(host.textContent).toContain('old link is hidden')
  })

  it('revoke with confirmed null code removes the link', async () => {
    api.revokeInvite.mockResolvedValue({
      success: true,
      data: { code: null, expires_at: null, max_uses: null, uses: 0, active: false },
    })
    await openAbout()
    click(buttonWith('Revoke link')); await settle()
    click(buttonsWith('Revoke link').pop()!); await settle()
    expect(host.textContent).not.toContain('code123')
    expect(host.textContent).toContain('Invite link revoked')
  })

  it('revoke with a malformed response hides the link and does not claim success', async () => {
    api.revokeInvite.mockResolvedValue(null)
    await openAbout()
    click(buttonWith('Revoke link')); await settle()
    click(buttonsWith('Revoke link').pop()!); await settle()
    expect(host.textContent).not.toContain('code123')
    expect(host.textContent).not.toContain('Invite link revoked. Nobody')
    expect(host.textContent).toContain('Could not confirm')
  })
})

describe('phase52 pressed touch feedback', () => {
  it('Communities-scoped :active tone, no tap delay, reduced-motion respected', () => {
    const css = readFileSync(join(__dirname, '../../index.css'), 'utf8')
    const phase52 = css.slice(css.indexOf('Phase 52 Communities'))
    expect(phase52).toContain('.communities-panel button:active:not(:disabled)')
    expect(phase52).toContain('touch-action: manipulation')
    expect(phase52).toContain('-webkit-tap-highlight-color: transparent')
    expect(phase52).toContain('.communities-danger-btn:active')
    expect(phase52).toContain('@media (prefers-reduced-motion: reduce)')
    expect(phase52).toContain('transform: none')
    // Scoped: no unscoped global button rule in the Phase 52 block.
    expect(phase52).not.toMatch(/(^|\n)button:active/)
  })
})
