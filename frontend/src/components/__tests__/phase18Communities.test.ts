import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'

vi.mock('../../services/api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  communityApi: {
    list: vi.fn(),
    discover: vi.fn(),
    join: vi.fn(),
    leave: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    addGroup: vi.fn(),
    removeGroup: vi.fn(),
    announce: vi.fn(),
    announcements: vi.fn(),
  },
}))

import { CommunitiesPanel } from '../CommunitiesPanel'
import { communityApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'

const api = communityApi as any
let host: HTMLDivElement
let root: Root

const mine = {
  id: 1, name: 'Alpha', description: 'Study circle', owner_id: 7,
  is_public: false, role: 'owner', joined: true, member_count: 2, group_count: 1,
  created_at: '2026-12-01T00:00:00Z',
  groups: [{ id: 9, title: 'Physics', avatar_url: null, member_count: 2 }],
}
const pub = {
  id: 5, name: 'Chess Circle', description: 'Weekly boards', owner_id: 8,
  is_public: true, role: null, joined: false, member_count: 3, group_count: 1,
  created_at: '2026-12-02T00:00:00Z', groups: [],
}
const pubJoined = { ...pub, role: 'member', joined: true, member_count: 4,
  groups: [{ id: 10, title: 'Boards', avatar_url: null, member_count: 3 }] }

function render() {
  act(() => {
    root.render(React.createElement(CommunitiesPanel, {
      onClose: vi.fn(), conversations: [], onOpenChat: vi.fn(),
    }))
  })
}
async function settle() { await act(async () => {}); await act(async () => {}) }
async function openDiscover() {
  click(buttonWith('Discover'))
  await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
  await settle()
}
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
  api.announcements.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 18 Communities discover/join/leave', () => {
  it('Discover lists public communities with honest count; Join flips to Joined + Leave', async () => {
    api.join.mockResolvedValue({ success: true, data: pubJoined })
    api.leave.mockResolvedValue({ success: true, data: pub })
    render(); await settle()
    await openDiscover()
    expect(api.discover).toHaveBeenCalledWith('')
    expect(host.textContent).toContain('Chess Circle')
    expect(host.textContent).toContain('Public')
    expect(host.textContent).toContain('3 members')
    expect(host.textContent).toContain('Private communities never appear here')

    click(buttonWith('Join Chess Circle')); await settle()
    expect(api.join).toHaveBeenCalledWith(5)
    expect(host.textContent).toContain('Joined')
    expect(host.textContent).toContain('4 members')

    // Phase 48: discover Leave is confirmed first (Cancel focused);
    // the API fires only on the explicit confirm button.
    click(buttonWith('Leave')); await settle()
    expect(api.leave).not.toHaveBeenCalled()
    expect(host.textContent).toContain('Leave “Chess Circle”?')
    expect(document.activeElement?.textContent?.trim()).toBe('Cancel')
    click(buttonWith('Leave community')); await settle()
    expect(api.leave).toHaveBeenCalledWith(5)
    expect(buttonWith('Join Chess Circle')).toBeTruthy()
  })

  it('Discover search is server-side by query', async () => {
    render(); await settle()
    await openDiscover()
    const input = host.querySelector('input[aria-label="Search public communities"]') as HTMLInputElement
    expect(input).not.toBeNull()
    setValue(input, 'chess')
    await act(async () => { await new Promise((r) => setTimeout(r, 350)) })
    await settle()
    expect(api.discover).toHaveBeenCalledWith('chess')
  })

  it('public preview gates announcements until join, then opens the thread', async () => {
    api.join.mockResolvedValue({ success: true, data: pubJoined })
    render(); await settle()
    await openDiscover()
    click(host.querySelector('[aria-label="Open Chess Circle"]')!); await settle()
    expect(host.textContent).toContain('Announcements open after you join')
    expect(api.announcements).not.toHaveBeenCalled()

    click(buttonWith('Join community')); await settle()
    expect(api.join).toHaveBeenCalledWith(5)
    expect(api.announcements).toHaveBeenCalledWith(5)
    expect(host.textContent).not.toContain('Announcements open after you join')
  })

  it('create form Public toggle explains discovery and sends is_public', async () => {
    api.create.mockResolvedValue({ success: true, data: { ...mine, id: 9, name: 'Open Club', is_public: true } })
    render(); await settle()
    click(buttonWith('Create')); await settle()
    expect(host.textContent).toContain('Private: only invited people')
    click(buttonWith('Public')); await settle()
    expect(host.textContent).toContain('anyone signed in can find this community in Discover')
    expect(host.textContent).toContain('Announcements and linked groups open only after they join')
    const name = host.querySelector('input[placeholder^="Community name"]') as HTMLInputElement
    setValue(name, 'Open Club')
    click(buttonWith('Create community')); await settle()
    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Open Club', is_public: true }),
    )
  })

  it('owner sees no Leave; member detail offers Leave community', async () => {
    api.list.mockResolvedValue({ success: true, data: [mine, pubJoined] })
    render(); await settle()
    click(host.querySelector('[aria-label="Open Alpha"]')!); await settle()
    click(buttonWith('About')); await settle()
    expect(host.textContent).toContain('As the owner you cannot leave')
    expect(buttonWith('Leave community')).toBeUndefined()
  })
})
