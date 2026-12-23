/**
 * Phase 23.1 Channels appearance (Krishna's WhatsApp Channel
 * screenshot): avatar/name/followers header + mute bell, wallpaper
 * stream, wide bubbles with time inside, reaction + real-forward
 * pills overlapping the bubble edge, date pills, forward picker.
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
    forwardPost: vi.fn(),
    polls: vi.fn(),
    createPoll: vi.fn(),
    votePoll: vi.fn(),
    closePoll: vi.fn(),
    deletePoll: vi.fn(),
  },
  convApi: { list: vi.fn() },
  uploadApi: { upload: vi.fn() },
  usersApi: { search: vi.fn() },
}))

import { ChannelsPanel } from '../ChannelsPanel'
import { channelApi, convApi } from '../../services/api'
import { channelDayLabel, summarizeReactions } from '../../utils/channels'

const api = channelApi as any
const convs = convApi as any

function chan(over: any = {}) {
  return {
    id: 1,
    name: 'Daily Notes',
    description: 'Notes',
    owner_id: 9,
    is_owner: false,
    is_admin: false,
    admin_count: 0,
    unread_count: 0,
    followed: true,
    follower_count: 6400,
    post_count: 2,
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
    forward_count: 0,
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

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  api.polls.mockResolvedValue({ success: true, data: [] })
  api.markRead.mockResolvedValue({ success: true, data: chan() })
  api.admins.mockResolvedValue({ success: true, data: [] })
  api.insights.mockResolvedValue({ success: true, data: {} })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 23.1 utils', () => {
  it('reaction summary: top four emojis, real total, mine flag', () => {
    const s = summarizeReactions([
      { emoji: '👍', count: 300, mine: false },
      { emoji: '❤️', count: 500, mine: true },
      { emoji: '😂', count: 200, mine: false },
      { emoji: '🔥', count: 100, mine: false },
      { emoji: '🙏', count: 50, mine: false },
      { emoji: '💀', count: 0, mine: false },
    ])
    expect(s.emojis).toEqual(['❤️', '👍', '😂', '🔥'])
    expect(s.total).toBe(1150)
    expect(s.mine).toBe(true)
    expect(summarizeReactions([])).toEqual({ emojis: [], total: 0, mine: false })
    expect(summarizeReactions(null).total).toBe(0)
  })

  it('day labels: Today, Yesterday, then a real date', () => {
    const now = new Date(2026, 11, 23, 12, 0)
    expect(channelDayLabel(new Date(2026, 11, 23, 9, 0).toISOString(), now)).toBe('Today')
    expect(channelDayLabel(new Date(2026, 11, 22, 21, 0).toISOString(), now)).toBe('Yesterday')
    expect(channelDayLabel(new Date(2026, 11, 19, 21, 0).toISOString(), now)).toContain('19')
    expect(channelDayLabel(null, now)).toBe('Updates')
  })
})

describe('Phase 23.1 panel appearance', () => {
  it('header shows avatar, name, real followers, mute bell; pills show real counts', async () => {
    api.list.mockResolvedValue({ success: true, data: [chan()] })
    api.posts.mockResolvedValue({
      success: true,
      data: [
        post(2, {
          content: 'Spin twins in tandem!',
          forward_count: 27,
          reactions: [
            { emoji: '❤️', count: 600, mine: false },
            { emoji: '💛', count: 400, mine: false },
          ],
        }),
        post(1, { content: 'Quiet post', edited_at: new Date().toISOString() }),
      ],
    })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Following channels"]')!)
    click(host.querySelector('[aria-label="Open Daily Notes"]')!)
    await settle()
    // Header: name + compact real follower count + mute bell, no badge.
    const header = host.querySelector('.channels-channel-header')!
    expect(header.textContent).toContain('Daily Notes')
    expect(header.textContent).toContain('6.4K followers')
    expect(header.querySelector('[aria-label="Mute channel"]')).not.toBeNull()
    expect(header.querySelector('.channels-avatar-sm')).not.toBeNull()
    expect(host.textContent).not.toMatch(/verified/i)
    // Wallpaper stream + Today date pill + bubbles.
    expect(host.querySelector('.channels-stream')).not.toBeNull()
    expect(host.querySelector('.channels-day-label')!.textContent).toContain('Today')
    expect(host.querySelectorAll('.channels-bubble').length).toBe(2)
    // Reaction pill: top emojis + compact real total (1K), forward pill: 27.
    const reactPill = host.querySelector('[aria-label="Reactions: 1000. React to post"]')!
    expect(reactPill.textContent).toContain('❤️')
    expect(reactPill.textContent).toContain('1K')
    const fwdPill = host.querySelector('[aria-label="Forward post, forwarded 27 times"]')!
    expect(fwdPill.textContent).toContain('27')
    // Empty state: subtle React affordance, no fake count; edited label kept.
    const quiet = host.querySelector('[aria-label="React to post"]')!
    expect(quiet.textContent).toContain('React')
    expect(quiet.textContent).not.toMatch(/\d/)
    expect(host.textContent).toContain('edited')
    // Time sits inside the bubble meta.
    expect(host.querySelector('.channels-bubble-meta time')).not.toBeNull()
  })

  it('forward picker forwards to chosen chats and updates the pill count live', async () => {
    api.list.mockResolvedValue({ success: true, data: [chan()] })
    api.posts.mockResolvedValue({
      success: true,
      data: [post(1, { content: 'Forward me', forward_count: 9 })],
    })
    convs.list.mockResolvedValue({
      success: true,
      data: [
        { id: 11, title: 'Crew', is_group: true },
        { id: 12, title: 'Asha', is_group: false },
      ],
    })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Following channels"]')!)
    click(host.querySelector('[aria-label="Open Daily Notes"]')!)
    await settle()
    click(host.querySelector('[aria-label="Forward post, forwarded 9 times"]')!)
    await settle()
    const dialog = host.querySelector('[role="dialog"][aria-labelledby="forward-post-title"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('Crew')
    expect(dialog.textContent).toContain('Group')
    click(dialog.querySelector('[aria-label="Forward to Crew"]')!)
    api.forwardPost.mockResolvedValue({
      success: true,
      data: { post_id: 1, forwarded_to: [11], forward_count: 10 },
    })
    const submit = Array.from(dialog.querySelectorAll('button')).find(
      (b) => b.textContent!.trim() === 'Forward',
    )!
    click(submit)
    await settle()
    expect(api.forwardPost).toHaveBeenCalledWith(1, 1, [11])
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    // Pill now shows the new real count without a reload.
    expect(
      host.querySelector('[aria-label="Forward post, forwarded 10 times"]'),
    ).not.toBeNull()
  })

  it('forward dialog Escape closes only the dialog, detail stays open', async () => {
    api.list.mockResolvedValue({ success: true, data: [chan()] })
    api.posts.mockResolvedValue({ success: true, data: [post(1)] })
    convs.list.mockResolvedValue({ success: true, data: [] })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Following channels"]')!)
    click(host.querySelector('[aria-label="Open Daily Notes"]')!)
    await settle()
    click(host.querySelector('[aria-label="Forward post"]')!)
    await settle()
    expect(host.querySelector('[role="dialog"]')!.textContent).toContain('No chats yet')
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      )
    })
    await settle()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(host.querySelector('[aria-label="Channel Daily Notes"]')).not.toBeNull()
    expect(api.forwardPost).not.toHaveBeenCalled()
  })
})

describe('Phase 23.1 wiring (source pins)', () => {
  const panel = readFileSync('src/components/ChannelsPanel.tsx', 'utf8')
  const css = readFileSync('src/index.css', 'utf8')
  const block = css.slice(css.indexOf('Phase 23.1 — Channels appearance'))

  it('wallpaper is pure CSS, stream has no nested scroller or trap', () => {
    expect(block).toContain('.channels-stream')
    expect(block).toContain('radial-gradient')
    expect(block).not.toContain('url(')
    expect(block).not.toContain('overflow-y: auto')
    expect(block).not.toContain('overscroll-behavior: contain')
    expect(block).toContain('touch-action: pan-y')
    expect(block).toContain('html[data-theme="light"] .channels-stream')
    expect(block).toContain('prefers-reduced-motion')
    expect(block).toContain('forced-colors: active')
  })

  it('pills overlap the bubble edge and reserve feed space', () => {
    expect(block).toContain('.channels-post-pills')
    expect(block).toContain('margin: -20px 0 0 12px')
    expect(block).toContain('.channels-stream .channels-feed { gap: 24px; }')
    expect(block).toContain('min-height: 44px')
    expect(panel).toContain('channels-jump-btn')
    expect(panel).toContain('Scroll to latest post')
    expect(panel).not.toContain('BadgeCheck')
  })
})
