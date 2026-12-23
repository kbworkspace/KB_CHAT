/**
 * Phase 23 Channels: admins who can post, unread badges, pin/edit,
 * post search, share link + QR dialog, About admins/insights.
 * Real panel against mocked channelApi/usersApi.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import React from 'react'

vi.mock('../../services/api', () => ({
  channelApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    follow: vi.fn(),
    unfollow: vi.fn(),
    mute: vi.fn(),
    posts: vi.fn(),
    post: vi.fn(),
    editPost: vi.fn(),
    pinPost: vi.fn(),
    markRead: vi.fn(),
    admins: vi.fn(),
    addAdmin: vi.fn(),
    removeAdmin: vi.fn(),
    insights: vi.fn(),
    deletePost: vi.fn(),
    reactPost: vi.fn(),
    polls: vi.fn(),
    createPoll: vi.fn(),
    votePoll: vi.fn(),
    closePoll: vi.fn(),
    deletePoll: vi.fn(),
    forwardPost: vi.fn(),
  },
  convApi: { list: vi.fn() },
  uploadApi: { upload: vi.fn() },
  usersApi: { search: vi.fn() },
}))

import { ChannelsPanel } from '../ChannelsPanel'
import { channelApi, usersApi } from '../../services/api'
import { canPostToChannel, channelRole, groupChannels, normalizeChannel } from '../../utils/channels'

const api = channelApi as any
const users = usersApi as any

function chan(id: number, over: any = {}) {
  return {
    id,
    name: `Channel ${id}`,
    description: `Desc ${id}`,
    owner_id: 9,
    is_owner: false,
    is_admin: false,
    admin_count: 0,
    unread_count: 0,
    followed: false,
    follower_count: id,
    post_count: 1,
    created_at: new Date().toISOString(),
    ...over,
  }
}

function post(id: number, over: any = {}) {
  return {
    id,
    channel_id: 1,
    sender_id: 9,
    sender_display_name: 'Owner',
    content: `Post ${id}`,
    message_type: 'text',
    is_pinned: false,
    edited_at: null,
    reactions: [],
    created_at: new Date().toISOString(),
    ...over,
  }
}

let host: HTMLDivElement
let root: Root

function renderPanel() {
  act(() => {
    root.render(React.createElement(ChannelsPanel, { onClose: () => {} }))
  })
}

async function settle() {
  await act(async () => {})
  await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
}

function click(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function pressEscape() {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
}

function buttonByText(text: string) {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent!.trim() === text)
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  api.posts.mockResolvedValue({ success: true, data: [] })
  api.polls.mockResolvedValue({ success: true, data: [] })
  api.markRead.mockResolvedValue({ success: true, data: chan(1) })
  api.admins.mockResolvedValue({ success: true, data: [] })
  api.insights.mockResolvedValue({
    success: true,
    data: {
      followers: 3, new_followers_7d: 1, posts: 2, posts_7d: 2,
      polls: 1, poll_votes: 4, reactions: 5, admins: 1,
      top_post: { post_id: 1, snippet: 'Post 1', reactions: 5 },
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 23 channel roles (utils)', () => {
  it('admin channels group under Yours and can post', () => {
    const rows = [
      normalizeChannel(chan(1, { is_owner: true }))!,
      normalizeChannel(chan(2, { is_admin: true, followed: true }))!,
      normalizeChannel(chan(3, { followed: true, unread_count: 4 }))!,
      normalizeChannel(chan(4))!,
    ]
    expect(rows.map(channelRole)).toEqual(['owner', 'admin', 'following', 'discover'])
    expect(rows.map(canPostToChannel)).toEqual([true, true, false, false])
    const groups = groupChannels(rows, '', null, false)
    expect(groups.yours.map((c) => c.id)).toEqual([1, 2])
    expect(groups.following.map((c) => c.id)).toEqual([3])
    expect(groups.discover.map((c) => c.id)).toEqual([4])
    expect(groups.counts).toEqual({ discover: 1, following: 1, yours: 2 })
    expect(rows[2].unread_count).toBe(4)
  })
})

describe('Phase 23 panel', () => {
  it('unread badge shows on the card and opening marks read', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [chan(3, { name: 'Followed One', followed: true, unread_count: 3 })],
    })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Following channels"]')!)
    expect(host.querySelector('.channels-unread-badge')!.textContent).toBe('3')
    click(host.querySelector('[aria-label="Open Followed One, 3 new posts"]')!)
    await settle()
    expect(api.markRead).toHaveBeenCalledWith(3)
    expect(host.querySelector('[aria-label="Channel Followed One"]')).not.toBeNull()
  })

  it('admin sees the composer and can pin; pinned banner + edited label render', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [chan(1, { name: 'Team Notes', is_admin: true, admin_count: 1 })],
    })
    api.posts.mockResolvedValue({
      success: true,
      data: [
        post(2, { content: 'Pinned hello', is_pinned: true, sender_id: 7, sender_display_name: 'Asha' }),
        post(1, { content: 'Edited hello', edited_at: new Date().toISOString() }),
      ],
    })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Your channels"]')!)
    click(host.querySelector('[aria-label="Open Team Notes"]')!)
    await settle()
    // Composer present for admin (not the readonly bar).
    expect(host.querySelector('[aria-label="Channel update"]')).not.toBeNull()
    expect(host.textContent).not.toContain('Only the owner and admins can post')
    // Pinned banner, byline for admin author, edited label.
    expect(host.querySelector('.channels-pinned-banner')!.textContent).toContain('Pinned hello')
    expect(host.textContent).toContain('by Asha')
    expect(host.textContent).toContain('edited')
    // Unpin via the post action.
    api.pinPost.mockResolvedValue({
      success: true,
      data: post(2, { content: 'Pinned hello', is_pinned: false, sender_id: 7, sender_display_name: 'Asha' }),
    })
    click(host.querySelectorAll('[aria-label="Post actions"]')[0])
    click(host.querySelector('[aria-label="Unpin post"]')!)
    await settle()
    expect(api.pinPost).toHaveBeenCalledWith(1, 2, false)
    expect(host.querySelector('.channels-pinned-banner')).toBeNull()
  })

  it('owner edits a post inline and Escape cancels an edit', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [chan(1, { name: 'Mine', is_owner: true })],
    })
    api.posts.mockResolvedValue({ success: true, data: [post(1, { content: 'Old text' })] })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Your channels"]')!)
    click(host.querySelector('[aria-label="Open Mine"]')!)
    await settle()
    click(host.querySelector('[aria-label="Post actions"]')!)
    click(host.querySelector('[aria-label="Edit post"]')!)
    const box = host.querySelector('[aria-label="Edit post text"]') as HTMLTextAreaElement
    expect(box).not.toBeNull()
    pressEscape()
    await settle()
    expect(host.querySelector('[aria-label="Edit post text"]')).toBeNull()
    // Detail stayed open — Escape closed only the edit layer.
    expect(host.querySelector('[aria-label="Channel Mine"]')).not.toBeNull()
    click(host.querySelector('[aria-label="Post actions"]')!)
    click(host.querySelector('[aria-label="Edit post"]')!)
    const box2 = host.querySelector('[aria-label="Edit post text"]') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype, 'value',
      )!.set!
      setter.call(box2, 'New text')
      box2.dispatchEvent(new Event('input', { bubbles: true }))
    })
    api.editPost.mockResolvedValue({
      success: true,
      data: post(1, { content: 'New text', edited_at: new Date().toISOString() }),
    })
    click(buttonByText('Save')!)
    await settle()
    expect(api.editPost).toHaveBeenCalledWith(1, 1, 'New text')
    expect(host.textContent).toContain('New text')
  })

  it('post search queries the server and clears back', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [chan(1, { name: 'Mine', is_owner: true })],
    })
    api.posts.mockResolvedValue({ success: true, data: [post(1, { content: 'Exam dates' })] })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Your channels"]')!)
    click(host.querySelector('[aria-label="Open Mine"]')!)
    await settle()
    const input = host.querySelector('[aria-label="Search posts in this channel"]') as HTMLInputElement
    expect(input).not.toBeNull()
    api.posts.mockResolvedValue({ success: true, data: [] })
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value',
      )!.set!
      setter.call(input, 'zzz')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    expect(api.posts).toHaveBeenCalledWith(1, 'zzz')
    expect(host.textContent).toContain('No posts match')
    click(buttonByText('Clear search')!)
    await settle()
    expect(api.posts).toHaveBeenLastCalledWith(1, undefined)
  })

  it('share dialog shows the deep link and Escape returns focus', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [chan(5, { name: 'Mine', is_owner: true })],
    })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Your channels"]')!)
    click(host.querySelector('[aria-label="Open Mine"]')!)
    await settle()
    const shareBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent!.trim() === 'Share',
    )!
    ;(shareBtn as HTMLElement).focus()
    click(shareBtn)
    await settle()
    const dialog = host.querySelector('[role="dialog"][aria-labelledby="share-channel-title"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('/channel/5')
    pressEscape()
    await settle()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(shareBtn)
  })

  it('About shows admins, owner adds one by search, insights are real counts', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [chan(1, { name: 'Mine', is_owner: true, admin_count: 1 })],
    })
    api.admins.mockResolvedValue({
      success: true,
      data: [{ user_id: 7, username: 'asha', display_name: 'Asha', avatar_url: null }],
    })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Your channels"]')!)
    click(host.querySelector('[aria-label="Open Mine"]')!)
    await settle()
    click(host.querySelector('#channel-tab-about')!)
    await settle()
    expect(api.admins).toHaveBeenCalledWith(1)
    expect(api.insights).toHaveBeenCalledWith(1)
    expect(host.textContent).toContain('@asha')
    expect(host.textContent).toContain('Most reacted post')
    expect(host.textContent).toContain('does not track post views')
    // Add another admin via people search.
    users.search.mockResolvedValue({
      success: true,
      data: [{ id: 8, username: 'ravi', display_name: 'Ravi', avatar_url: null }],
    })
    const input = host.querySelector('[aria-label="Search people to make admin"]') as HTMLInputElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value',
      )!.set!
      setter.call(input, 'rav')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    api.addAdmin.mockResolvedValue({
      success: true,
      data: { user_id: 8, username: 'ravi', display_name: 'Ravi', avatar_url: null },
    })
    click(host.querySelector('[aria-label="Make Ravi an admin"]')!)
    await settle()
    expect(api.addAdmin).toHaveBeenCalledWith(1, 'ravi')
    expect(host.textContent).toContain('@ravi')
    // Remove needs confirmation naming the admin.
    click(host.querySelector('[aria-label="Remove admin Ravi"]')!)
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Remove Ravi?')
    pressEscape()
    await settle()
    expect(api.removeAdmin).not.toHaveBeenCalled()
  })

  it('deep-link stash opens the channel after list load', async () => {
    localStorage.setItem('kb_open_channel', '4')
    api.list.mockResolvedValue({
      success: true,
      data: [chan(4, { name: 'Linked', followed: true })],
    })
    renderPanel()
    await settle()
    expect(host.querySelector('[aria-label="Channel Linked"]')).not.toBeNull()
    expect(localStorage.getItem('kb_open_channel')).toBeNull()
  })
})

describe('Phase 23 wiring (source pins)', () => {
  const panel = readFileSync('src/components/ChannelsPanel.tsx', 'utf8')
  const app = readFileSync('src/App.tsx', 'utf8')
  const css = readFileSync('src/index.css', 'utf8')

  it('live channel.post events refresh feed/badges; route exists', () => {
    expect(panel).toContain("wsService.on('channel.post'")
    expect(app).toContain('path="/channel/:id"')
    expect(app).toContain('kb_pending_channel')
  })

  it('no nested scroll trap added; badge/pinned styles shipped', () => {
    expect(css).toContain('.channels-unread-badge')
    expect(css).toContain('.channels-pinned-item')
    expect(css).toContain('.channels-share-qr')
    const start = css.indexOf('Phase 23 — Channels')
    const phase23 = css.slice(start, css.indexOf('Phase 11.4', start))
    expect(phase23).not.toContain('overflow-y: auto')
    expect(phase23).not.toContain('overscroll-behavior: contain')
  })
})
