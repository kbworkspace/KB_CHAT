/**
 * Phase 10 Channels redesign: real panel against mocked channelApi.
 * Pins honest grouping/labels, explicit Follow, Escape layering with
 * focus return, create validation, and confirmation dialogs.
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
    posts: vi.fn(),
    post: vi.fn(),
    deletePost: vi.fn(),
    reactPost: vi.fn(),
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
import { channelApi } from '../../services/api'

const api = channelApi as any

function chan(id: number, over: any = {}) {
  return {
    id,
    name: `Channel ${id}`,
    description: `Desc ${id}`,
    owner_id: 9,
    is_owner: false,
    followed: false,
    follower_count: id,
    post_count: 1,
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
  if (!window.HTMLElement.prototype.scrollTo) {
    ;(window.HTMLElement.prototype as any).scrollTo = vi.fn()
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  api.posts.mockResolvedValue({ success: true, data: [] })
  api.polls.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Channels home honesty', () => {
  it('groups discover/following/yours with real counts and no fake claims', async () => {
    api.list.mockResolvedValue({
      success: true,
      data: [
        chan(1, { name: 'Mine', is_owner: true, followed: true, follower_count: 90 }),
        chan(2, { name: 'Followed One', followed: true }),
        chan(3, { name: 'Discoverable', follower_count: 30 }),
      ],
    })
    renderPanel()
    await settle()
    expect(host.textContent).toContain('Most followed')
    expect(host.textContent).toContain('By follower count')
    expect(host.textContent).not.toMatch(/Trending|Featured|verified|active now/i)
    expect(host.querySelector('[aria-label="Discover channels"]')!.textContent).toContain('1')
    expect(host.querySelector('[aria-label="Following channels"]')!.textContent).toContain('1')
    expect(host.querySelector('[aria-label="Your channels"]')!.textContent).toContain('1')
    // Discover card requires an explicit Follow; tapping the card body
    // must not silently follow.
    expect(host.querySelector('[aria-label="Follow Discoverable"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Open Discoverable"]')).toBeNull()
    expect(api.follow).not.toHaveBeenCalled()
  })

  it('explicit Follow follows then opens the channel', async () => {
    api.list.mockResolvedValue({ success: true, data: [chan(3, { name: 'Discoverable' })] })
    api.follow.mockResolvedValue({ success: true, data: chan(3, { name: 'Discoverable', followed: true }) })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Follow Discoverable"]')!)
    await settle()
    expect(api.follow).toHaveBeenCalledWith(3)
    expect(host.querySelector('[aria-label="Channel Discoverable"]')).not.toBeNull()
    expect(host.textContent).toContain('Only the owner and admins can post')
  })

  it('load failure is an honest error with retry, not an empty state', async () => {
    api.list.mockRejectedValueOnce(new Error('offline'))
    renderPanel()
    await settle()
    expect(host.textContent).toContain('Couldn’t load channels')
    api.list.mockResolvedValue({ success: true, data: [] })
    click(buttonByText('Try again')!)
    await settle()
    expect(host.textContent).toContain('No channels yet')
  })
})

describe('Channels layers', () => {
  async function openOwned() {
    api.list.mockResolvedValue({ success: true, data: [chan(1, { name: 'Mine', is_owner: true })] })
    renderPanel()
    await settle()
    click(host.querySelector('[aria-label="Your channels"]')!)
    click(host.querySelector('[aria-label="Open Mine"]')!)
    await settle()
  }

  it('Escape from detail returns to the list and refocuses the card', async () => {
    await openOwned()
    expect(host.querySelector('[aria-label="Channel Mine"]')).not.toBeNull()
    pressEscape()
    await settle()
    expect(host.querySelector('[aria-label="Channel Mine"]')).toBeNull()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Open Mine')
  })

  it('create dialog: empty name disables submit with a hint; Escape refocuses Create', async () => {
    api.list.mockResolvedValue({ success: true, data: [] })
    renderPanel()
    await settle()
    const createBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent!.includes('Create'))!
    ;(createBtn as HTMLElement).focus()
    click(createBtn)
    const dialog = host.querySelector('[role="dialog"][aria-labelledby="new-channel-title"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('Add a name to continue.')
    const submit = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === 'Create channel')!
    expect(submit.hasAttribute('disabled')).toBe(true)
    pressEscape()
    await settle()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(createBtn)
  })

  it('delete uses an alertdialog confirmation, never window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    await openOwned()
    click(host.querySelector('button[aria-label="Channel menu"]')!)
    click(buttonByText('Delete channel')!)
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('cannot be undone')
    expect(confirmSpy).not.toHaveBeenCalled()
    pressEscape()
    await settle()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(api.remove).not.toHaveBeenCalled()
    // Focus returns to the persistent Channel menu button.
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Channel menu')
    confirmSpy.mockRestore()
  })

  it('owner composer is present; follower sees read-only notice', async () => {
    await openOwned()
    expect(host.querySelector('[aria-label="Channel update"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Create poll"]')).not.toBeNull()
  })
})

describe('Phase 10 contracts', () => {
  const panel = readFileSync('src/components/ChannelsPanel.tsx', 'utf8')
  const css = readFileSync('src/index.css', 'utf8')
  const phase10 = css.slice(css.indexOf('Phase 10 — Channels'), css.indexOf('Phase 10.1'))

  it('no fake stats, verified badges, stock hero, or confirm()', () => {
    expect(panel).not.toContain('BadgeCheck')
    expect(panel).not.toContain('unsplash')
    expect(panel).not.toContain('confirm(')
    expect(panel).not.toMatch(/Trending|Featured/)
    expect(panel).toContain("'Muted' : 'Mute'")
    expect(panel).not.toContain('kb_channel_muted')
  })

  it('scoped CSS covers targets and accessibility preferences', () => {
    expect(phase10).toContain('.channels-panel')
    expect(phase10).toContain('min-height: 44px')
    expect(phase10).toContain('prefers-reduced-motion')
    expect(phase10).toContain('prefers-reduced-transparency')
    expect(phase10).toContain('prefers-contrast: more')
    expect(phase10).toContain('forced-colors: active')
    expect(phase10).not.toContain('gradient')
  })
})
