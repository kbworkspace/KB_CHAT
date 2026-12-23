/**
 * Phase 28: user profiles + Contact Info vs Group Info split.
 * - UserProfilePanel rendering (rich / blocked / own / error-retry)
 * - GroupPanel 1:1 has NO Leave/Members; group keeps both + search
 * - ChatHeader tap: 1:1 opens profile, group opens group info
 * - mute/disappearing chip helpers + profile store focus return
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'

const api = vi.hoisted(() => ({
  getByUsername: vi.fn(),
  create: vi.fn(),
  mediaSummary: vi.fn(),
  setDisappearing: vi.fn(),
  mute: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  blockList: vi.fn(),
  report: vi.fn(),
}))

vi.mock('../../services/api', () => ({
  usersApi: { getByUsername: api.getByUsername, search: vi.fn(async () => ({ success: true, data: [] })) },
  convApi: {
    create: api.create,
    mediaSummary: api.mediaSummary,
    setDisappearing: api.setDisappearing,
    updateGroup: vi.fn(async () => ({ success: true })),
    addMembers: vi.fn(async () => ({ success: true })),
    removeMember: vi.fn(async () => ({ success: true })),
    setMemberRole: vi.fn(async () => ({ success: true })),
    transferOwnership: vi.fn(async () => ({ success: true })),
    delete: vi.fn(async () => ({ success: true })),
  },
  extendedApi: {
    mute: api.mute,
    clear: vi.fn(async () => ({ success: true })),
    exportChat: vi.fn(async () => ({ success: true, data: {} })),
  },
  blockApi: { block: api.block, unblock: api.unblock, list: api.blockList },
  groupInviteApi: {
    get: vi.fn(async () => ({ success: true, data: { invite_token: null } })),
    create: vi.fn(), disable: vi.fn(),
  },
  uploadApi: { upload: vi.fn() },
  santaApi: { status: vi.fn(async () => ({ success: true, data: null })), draw: vi.fn(), reveal: vi.fn() },
  moderationApi: { report: api.report },
  authApi: { me: vi.fn() },
}))

vi.mock('../../services/websocket', () => ({
  default: { connect: vi.fn(), disconnect: vi.fn(), setTokenProvider: vi.fn(), on: vi.fn(() => () => {}) },
}))

import { UserProfilePanel } from '../UserProfilePanel'
import { GroupPanel } from '../GroupPanel'
import { ChatHeader } from '../ChatHeader'
import { useAuthStore } from '../../store/auth'
import { useChatStore } from '../../store/chat'
import { useProfileViewStore } from '../../store/profileView'
import { activeMuteOption, DISAPPEARING_OPTIONS, joinedLabel } from '../../utils/profile'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

let host: HTMLDivElement
let root: Root

function render(el: React.ReactElement) {
  act(() => { root.render(el) })
}
async function flush() {
  await act(async () => {})
  await act(async () => {})
}
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
function buttonByText(text: string) {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text))
}

const richProfile = {
  id: 7, username: 'alice', display_name: 'Alice A', avatar_url: 'https://x/a.jpg',
  about: 'Hello there', is_online: true, last_seen: null,
  created_at: '2025-03-10T00:00:00Z', is_self: false,
  blocked_by_me: false, has_blocked_me: false,
  status_message: 'Busy building', active_status_count: 2, conversation_id: 42,
  common_groups: [{ id: 9, title: 'Builders', avatar_url: null, member_count: 5 }],
  common_communities: [{ id: 3, name: 'Tamil Makers', avatar_url: null }],
  common_channels: [{ id: 4, name: 'Daily Tips', avatar_url: null }],
}

const dmConv: any = {
  id: 42, is_group: false, title: 'Alice A', avatar_url: null, unread_count: 0,
  is_muted: false, muted_until: null, disappearing_seconds: null,
  members: [
    { id: 1, user_id: 1, username: 'me', display_name: 'Me', role: 'member' },
    { id: 2, user_id: 7, username: 'alice', display_name: 'Alice A', role: 'member', is_online: true },
  ],
}
const groupConv: any = {
  id: 9, is_group: true, title: 'Builders', description: 'We build', avatar_url: null,
  unread_count: 0, is_muted: true, muted_until: null, disappearing_seconds: 86400,
  members: [
    { id: 1, user_id: 1, username: 'me', display_name: 'Me', role: 'owner' },
    { id: 2, user_id: 7, username: 'alice', display_name: 'Alice A', role: 'admin', is_online: true },
    { id: 3, user_id: 8, username: 'bob', display_name: 'Bob B', role: 'member' },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useAuthStore.setState({ user: { id: 1, username: 'me', display_name: 'Me' } as any })
  useChatStore.setState({ conversations: [dmConv, groupConv] } as any)
  useProfileViewStore.setState({ username: null })
  api.mediaSummary.mockResolvedValue({
    success: true, data: { media: 3, links: 2, docs: 1, voice: 4, total_messages: 120 },
  })
  api.blockList.mockResolvedValue({ success: true, data: [] })
  api.mute.mockResolvedValue({ success: true, data: { is_muted: true, muted_until: null } })
  api.setDisappearing.mockResolvedValue({ success: true, data: { disappearing_seconds: 604800 } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('phase28 UserProfilePanel', () => {
  it('renders rich profile: status, joined, common lists, quick actions', async () => {
    api.getByUsername.mockResolvedValue({ success: true, data: richProfile })
    const onJump = vi.fn()
    const onCallBack = vi.fn()
    render(React.createElement(UserProfilePanel, {
      username: 'alice', onClose: () => {}, onJump, onCallBack,
    }))
    await flush()
    const text = host.textContent || ''
    expect(text).toContain('Alice A')
    expect(text).toContain('@alice')
    expect(text).toContain('Online')
    expect(text).toContain('Busy building')
    expect(text).toContain('Hello there')
    expect(text).toContain('Joined March 2025')
    expect(text).toContain('Active status')
    expect(text).toContain('Groups in common')
    expect(text).toContain('Builders')
    expect(text).toContain('5 members')
    expect(text).toContain('Communities in common')
    expect(text).toContain('Channels in common')
    expect(text).toContain('Block Alice A')
    expect(text).toContain('Report Alice A')
    // Message jumps to the existing DM; common group tap jumps too.
    click(buttonByText('Message')!)
    expect(onJump).toHaveBeenCalledWith(42)
    click(buttonByText('Builders')!)
    expect(onJump).toHaveBeenCalledWith(9)
    // Voice call carries the CallsPanel-style target.
    click(buttonByText('Voice')!)
    expect(onCallBack).toHaveBeenCalledWith(expect.objectContaining({
      peerId: 7, peerName: 'Alice A', conversationId: 42, type: 'voice',
    }))
  })

  it('blocked_by_me: honest banner + unblock, no message/call actions', async () => {
    api.getByUsername.mockResolvedValue({
      success: true,
      data: { ...richProfile, blocked_by_me: true, about: null, status_message: null, common_groups: [], conversation_id: null },
    })
    api.unblock.mockResolvedValue({ success: true })
    render(React.createElement(UserProfilePanel, {
      username: 'alice', onClose: () => {}, onJump: () => {}, onCallBack: () => {},
    }))
    await flush()
    expect(host.textContent).toContain('You blocked Alice A.')
    expect(buttonByText('Message')).toBeUndefined()
    expect(buttonByText('Voice')).toBeUndefined()
    click(buttonByText('Unblock')!)
    await flush()
    expect(api.unblock).toHaveBeenCalledWith(7)
    expect(host.textContent).toContain('Alice A unblocked')
  })

  it('has_blocked_me: honest banner, no message/call, report stays', async () => {
    api.getByUsername.mockResolvedValue({
      success: true,
      data: { ...richProfile, has_blocked_me: true, about: null, common_groups: [], common_communities: [], common_channels: [] },
    })
    render(React.createElement(UserProfilePanel, {
      username: 'alice', onClose: () => {}, onJump: () => {}, onCallBack: () => {},
    }))
    await flush()
    expect(host.textContent).toContain("You can't message Alice A right now.")
    expect(host.textContent).toContain('blocked you')
    expect(buttonByText('Message')).toBeUndefined()
    expect(buttonByText('Report Alice A')).toBeTruthy()
  })

  it('own profile: Edit profile instead of message/block/report', async () => {
    api.getByUsername.mockResolvedValue({
      success: true,
      data: { ...richProfile, id: 1, username: 'me', display_name: 'Me', is_self: true, conversation_id: null },
    })
    const onEditOwn = vi.fn()
    render(React.createElement(UserProfilePanel, {
      username: 'me', onClose: () => {}, onJump: () => {}, onCallBack: () => {}, onEditOwn,
    }))
    await flush()
    expect(host.textContent).toContain('Your profile')
    expect(buttonByText('Message')).toBeUndefined()
    expect(buttonByText('Block')).toBeUndefined()
    click(buttonByText('Edit profile')!)
    expect(onEditOwn).toHaveBeenCalled()
  })

  it('error state offers retry and recovers', async () => {
    api.getByUsername
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValue({ success: true, data: richProfile })
    render(React.createElement(UserProfilePanel, { username: 'alice', onClose: () => {} }))
    await flush()
    expect(host.textContent).toContain('Could not load this profile')
    click(buttonByText('Try again')!)
    await flush()
    expect(host.textContent).toContain('Alice A')
    expect(api.getByUsername).toHaveBeenCalledTimes(2)
  })

  it('report uses moderationApi.report(user, id, reason)', async () => {
    api.getByUsername.mockResolvedValue({ success: true, data: richProfile })
    api.report.mockResolvedValue({ success: true })
    render(React.createElement(UserProfilePanel, { username: 'alice', onClose: () => {} }))
    await flush()
    click(buttonByText('Report Alice A')!)
    await flush()
    const select = host.querySelector('#report-reason') as HTMLSelectElement
    expect(select).toBeTruthy()
    expect(Array.from(select.options).map((o) => o.value)).toEqual(
      ['spam', 'harassment', 'hate', 'explicit', 'scam', 'violence', 'other'],
    )
    click(buttonByText('Submit report')!)
    await flush()
    expect(api.report).toHaveBeenCalledWith('user', 7, 'spam', undefined)
  })
})

describe('phase28 GroupPanel 1:1 vs group', () => {
  it('1:1 Contact Info: profile hero, quick actions, media counts, NO Leave/Members', async () => {
    api.getByUsername.mockResolvedValue({ success: true, data: richProfile })
    const onCall = vi.fn()
    const onSearch = vi.fn()
    render(React.createElement(GroupPanel, {
      conversation: dmConv, onClose: () => {}, onUpdated: () => {}, onCall, onSearch,
      onWallpaper: () => {},
    }))
    await flush()
    const text = host.textContent || ''
    expect(text).toContain('Contact Info')
    expect(text).toContain('@alice')
    expect(text).toContain('View profile')
    expect(text).toContain('Media, links and docs')
    expect(text).toContain('120 messages in this chat')
    expect(text).toContain('Notifications')
    expect(text).toContain('Disappearing messages')
    expect(text).toContain('Chat wallpaper')
    expect(text).toContain('Clear chat')
    expect(text).toContain('Block Alice A')
    expect(text).toContain('Report Alice A')
    // The Krishna screenshot bugs: no group furniture on a 1:1 page.
    expect(text).not.toContain('Leave')
    expect(text).not.toContain('members •')
    expect(host.querySelector('input[aria-label="Search members"]')).toBeNull()
    expect(api.mediaSummary).toHaveBeenCalledWith(42)
    click(buttonByText('Voice')!)
    expect(onCall).toHaveBeenCalledWith('voice')
    click(buttonByText('Search')!)
    expect(onSearch).toHaveBeenCalled()
    // Hero tap opens the profile sheet.
    click(host.querySelector('button[aria-label="View Alice A\'s profile"]')!)
    expect(useProfileViewStore.getState().username).toBe('alice')
  })

  it('group Group Info: members+search+roles, Leave, report group, mute Always active', async () => {
    render(React.createElement(GroupPanel, {
      conversation: groupConv, onClose: () => {}, onUpdated: () => {}, onCall: () => {},
    }))
    await flush()
    const text = host.textContent || ''
    expect(text).toContain('Group Info')
    expect(text).toContain('3 members')
    expect(text).toContain("You're the owner")
    expect(text).toContain('Leave group')
    expect(text).toContain('Report group')
    expect(text).not.toContain('Block Alice')
    const always = buttonByText('Always')!
    expect(always.getAttribute('aria-pressed')).toBe('true')
    // Member search filters; member tap opens profile.
    const input = host.querySelector('input[aria-label="Search members"]') as HTMLInputElement
    expect(input).toBeTruthy()
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'bob')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.textContent).toContain('Bob B')
    expect(host.textContent).not.toContain('@alice')
    click(host.querySelector('button[aria-label="View Bob B\'s profile"]')!)
    expect(useProfileViewStore.getState().username).toBe('bob')
  })

  it('mute chips call extendedApi.mute with duration; disappearing uses backend values', async () => {
    api.getByUsername.mockResolvedValue({ success: true, data: richProfile })
    render(React.createElement(GroupPanel, {
      conversation: dmConv, onClose: () => {}, onUpdated: () => {},
    }))
    await flush()
    click(buttonByText('8 hours')!)
    await flush()
    expect(api.mute).toHaveBeenCalledWith(42, true, '8h')
    click(host.querySelector('button[aria-label="Disappearing after 7 days"]')!)
    await flush()
    expect(api.setDisappearing).toHaveBeenCalledWith(42, 604800)
  })
})

describe('phase28 ChatHeader tap + store + helpers', () => {
  it('1:1 header tap opens profile; group header tap opens group info', () => {
    const onInfo = vi.fn()
    render(React.createElement(ChatHeader, { conv: dmConv, currentUserId: 1, onInfo }))
    click(host.querySelector('button[aria-label="View Alice A\'s profile"]')!)
    expect(useProfileViewStore.getState().username).toBe('alice')
    expect(onInfo).not.toHaveBeenCalled()
    useProfileViewStore.setState({ username: null })
    render(React.createElement(ChatHeader, { conv: groupConv, currentUserId: 1, onInfo }))
    click(host.querySelector('button[aria-label="Group info"]')!)
    expect(onInfo).toHaveBeenCalled()
    expect(useProfileViewStore.getState().username).toBeNull()
  })

  it('profile store strips @, ignores empty, returns focus on close', () => {
    const btn = document.createElement('button')
    document.body.appendChild(btn)
    btn.focus()
    useProfileViewStore.getState().openProfile('@alice')
    expect(useProfileViewStore.getState().username).toBe('alice')
    useProfileViewStore.getState().closeProfile()
    expect(useProfileViewStore.getState().username).toBeNull()
    expect(document.activeElement).toBe(btn)
    useProfileViewStore.getState().openProfile('  ')
    expect(useProfileViewStore.getState().username).toBeNull()
    btn.remove()
  })

  it('activeMuteOption: off/always/timed/expired', () => {
    const now = new Date('2026-12-23T10:00:00Z')
    expect(activeMuteOption(false, null, now)).toBe('off')
    expect(activeMuteOption(true, null, now)).toBe('always')
    expect(activeMuteOption(true, '2026-12-23T10:30:00Z', now)).toBe('1h')
    expect(activeMuteOption(true, '2026-12-23T17:00:00Z', now)).toBe('8h')
    expect(activeMuteOption(true, '2026-12-24T09:00:00Z', now)).toBe('24h')
    expect(activeMuteOption(true, '2026-12-28T10:00:00Z', now)).toBe('7d')
    expect(activeMuteOption(true, '2026-12-23T09:00:00Z', now)).toBe('off')
    expect(DISAPPEARING_OPTIONS.map((o) => o.seconds)).toEqual([null, 86400, 604800, 7776000])
    expect(joinedLabel('2025-03-10T00:00:00Z')).toBe('Joined March 2025')
    expect(joinedLabel(null)).toBeNull()
  })

  it('wiring: ChatPanels overlays profile, ChatPage Escape closes it before panels', () => {
    const panels = read('../ChatPanels.tsx')
    expect(panels).toContain('UserProfilePanel')
    expect(panels).toContain('profileUsername')
    expect(panels).toContain('absolute inset-0 z-10')
    const page = read('../../pages/ChatPage.tsx')
    const profileIdx = page.indexOf('if (profileUsername) { closeProfile(); return true }')
    const panelsIdx = page.indexOf('if (showProfile || showGroupInfo')
    expect(profileIdx).toBeGreaterThan(-1)
    expect(profileIdx).toBeLessThan(panelsIdx)
    // Entry points all route through the store.
    for (const f of ['../GlobalSearch.tsx', '../ContactsPanel.tsx', '../CommunitiesPanel.tsx', '../ChannelsPanel.tsx']) {
      expect(read(f)).toContain('openProfile(')
    }
    expect(read('../GlobalSearch.tsx')).not.toContain('nav(`/u/')
  })
})
