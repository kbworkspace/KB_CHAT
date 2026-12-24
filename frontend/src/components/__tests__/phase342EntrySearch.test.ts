/**
 * Phase 34.2 — entry points + search root-cause fixes.
 * 1) Welcome-header Search opened in-chat search (not rendered with no
 *    conversation) so it looked dead; it must open global search.
 * 2) Leaderboard/Highlights had no desktop entry (mobile header/menu
 *    only); desktop rail + welcome header + palette now carry them.
 * 3) Broadcast search clear is one inside-input clear like every panel;
 *    0 lists + query shows no-match with Show all, not generic empty.
 * 4) Emoji sheet taller than ~1.5 rows, contained grid scroll.
 * 5) Games menu list pinned; removed games stay gone everywhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
  broadcastApi: {
    list: vi.fn(), create: vi.fn(), remove: vi.fn(), rename: vi.fn(), send: vi.fn(),
    members: vi.fn(), addMember: vi.fn(), removeMember: vi.fn(),
  },
  msgApi: { receipts: vi.fn() },
}))

import { BroadcastPanel } from '../BroadcastPanel'
import { DesktopNav } from '../MobileNav'
import { buildCommands } from '../CommandPalette'
import { broadcastApi } from '../../services/api'

const bList = (broadcastApi as any).list
const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
const page = (p: string) => readFileSync(join(__dirname, '..', '..', p), 'utf8')

let host: HTMLDivElement
let root: Root
const render = (el: React.ReactElement) => act(() => { root.render(el) })
const flush = async () => { await act(async () => {}); await act(async () => {}) }
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) }) }
const setField = (el: HTMLInputElement, v: string) => act(() => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, v)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

describe('phase 34.2 header search opens global search', () => {
  it('welcome header uses onGlobalSearch, in-chat header keeps onSearch', () => {
    const view = src('ChatView.tsx')
    expect(view).toContain('onClick={onGlobalSearch || onSearch}')
    expect(view).toContain('aria-label="Global search"')
    // Active-conversation header still gets the in-chat toggle.
    expect(view).toContain('onSearch={onSearch}')
    const chatPage = page('pages/ChatPage.tsx')
    expect(chatPage).toContain('onGlobalSearch={() => setShowSearch(true)}')
    expect(chatPage).toContain('onSearch={() => setShowMessageSearch(!showMessageSearch)}')
    expect(chatPage).toContain('<GlobalSearch')
    expect(chatPage).toContain('open={showSearch}')
  })
})

describe('phase 34.2 Leaderboard/Highlights entry points', () => {
  it('desktop rail renders labelled 44px+ entries that fire', async () => {
    const seen: string[] = []
    render(React.createElement(DesktopNav, {
      active: 'chats', onTabChange: () => {},
      onLeaderboard: () => seen.push('leaderboard'),
      onHighlights: () => seen.push('highlights'),
    }))
    const lb = host.querySelector('[data-nav-action="leaderboard"]') as HTMLButtonElement
    const hl = host.querySelector('[data-nav-action="highlights"]') as HTMLButtonElement
    expect(lb?.getAttribute('aria-label')).toBe('Leaderboard')
    expect(hl?.getAttribute('aria-label')).toBe('Highlights')
    expect(lb?.textContent).toContain('Leaderboard')
    expect(hl?.textContent).toContain('Highlights')
    // Same rail item class as main sections (min-height 56px in CSS).
    expect(lb.className).toContain('desktop-nav-item')
    expect(hl.className).toContain('desktop-nav-item')
    await click(lb); await click(hl)
    expect(seen).toEqual(['leaderboard', 'highlights'])
    const css = page('index.css')
    expect(css).toContain('min-height: 56px; min-width: 44px;')
  })

  it('mobile keeps trophy + more-options entries; palette has both', () => {
    const sidebar = src('ChatSidebar.tsx')
    expect(sidebar).toContain('aria-label="Leaderboard"')
    expect(sidebar).toContain('menuFire(onLeaderboard)')
    expect(sidebar).toContain('menuFire(onHighlights)')
    const seen: string[] = []
    const noop = () => {}
    const cmds = buildCommands({
      onNewChat: noop, onNewGroup: noop, onNewStatus: noop, onSettings: noop,
      onSaved: noop, onCalls: noop, onNotifications: noop, onToggleTheme: noop,
      onLogout: noop,
      onLeaderboard: () => seen.push('leaderboard'),
      onHighlights: () => seen.push('highlights'),
    })
    cmds.find(c => c.id === 'leaderboard')?.action()
    cmds.find(c => c.id === 'highlights')?.action()
    expect(seen).toEqual(['leaderboard', 'highlights'])
    const chatPage = page('pages/ChatPage.tsx')
    expect(chatPage).toContain('onLeaderboard={() => { closeAllPanels(); setShowLeaderboard(true) }}')
    expect(chatPage).toContain('onHighlights={() => { closeAllPanels(); setShowHighlights(true) }}')
  })
})

describe('phase 34.2 broadcast search', () => {
  it('0 lists + query shows no-match with Show all, not generic empty', async () => {
    bList.mockResolvedValue({ success: true, data: [] })
    render(React.createElement(BroadcastPanel, { onClose: () => {} }))
    await flush()
    expect(host.textContent).toContain('No broadcast lists yet')
    const input = host.querySelector('input[aria-label="Search broadcast lists"]') as HTMLInputElement
    setField(input, 'family')
    await flush()
    expect(host.textContent).toContain('No lists match')
    expect(host.textContent).toContain('family')
    expect(host.textContent).not.toContain('No broadcast lists yet')
    const showAll = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Show all lists')!
    expect(showAll).toBeTruthy()
    await click(showAll)
    expect(input.value).toBe('')
    expect(host.textContent).toContain('No broadcast lists yet')
  })

  it('single clear inside the search field, unified across panels', async () => {
    bList.mockResolvedValue({ success: true, data: [] })
    render(React.createElement(BroadcastPanel, { onClose: () => {} }))
    await flush()
    const input = host.querySelector('input[aria-label="Search broadcast lists"]') as HTMLInputElement
    // No native cancel compartment beside the custom clear.
    expect(input.type).toBe('text')
    expect(input.getAttribute('inputmode')).toBe('search')
    setField(input, 'x')
    await flush()
    const clears = host.querySelectorAll('button[aria-label="Clear broadcast search"]')
    expect(clears).toHaveLength(1)
    expect(clears[0].className).toContain('kz342-search-clear')
    expect(clears[0].parentElement?.className).toContain('kz32-search')
    await click(clears[0])
    expect(input.value).toBe('')
    for (const f of ['BroadcastPanel.tsx', 'HighlightsPanel.tsx', 'NotificationPanel.tsx', 'SavedMessagesPanel.tsx', 'Leaderboard.tsx']) {
      const s = src(f)
      expect(s, f).toContain('kz342-search-clear')
      expect(s, f).toContain('inputMode="search"')
      expect(s, f).not.toContain('type="search"')
    }
    const css = src('phase34-panels.css')
    expect(css).toContain('.kz32-search .kz342-search-clear')
    expect(css).toContain('width: 44px; height: 44px')
    expect(css).toContain('background: transparent')
  })
})

describe('phase 34.2 emoji sheet height', () => {
  it('taller definite height, picker fills it, grid scroll contained', () => {
    const sheet = src('MediaSheet.tsx')
    expect(sheet).toContain('kz342-emoji-wrap')
    expect(sheet).toContain('height="100%"')
    expect(sheet).not.toContain('height={280}')
    const css = page('index.css')
    expect(css).toContain('.kz342-emoji-wrap')
    expect(css).toContain('height: clamp(340px, 54dvh, 500px)')
    expect(css).toContain('height: clamp(320px, 52dvh, 460px)')
    expect(css).toContain('overscroll-behavior: contain')
    expect(css).toContain('overflow-x: hidden !important')
    expect(css).toContain('grid-template-columns: repeat(auto-fill, minmax(44px, 1fr))')
  })
})

describe('phase 34.2 games menu', () => {
  it('exact remaining list; removed games have zero user-facing refs', () => {
    const composer = src('MessageComposer.tsx')
    const gamesMenu = composer.slice(composer.indexOf('aria-label="Games"'))
    const labels = ['Tic-Tac-Toe', 'Rock-Paper-Scissors', 'Connect Four', 'Chess', 'Truth or Dare', 'Watch Together']
    for (const label of labels) expect(gamesMenu).toContain(label)
    // Only the games menu is labelled Games (effects/rewrite/live fixed).
    expect(composer.match(/aria-label="Games"/g)).toHaveLength(1)
    expect(composer).toContain('aria-label="Send with effect"')
    expect(composer).toContain('aria-label="Rewrite with AI"')
    expect(composer).toContain('aria-label="Live location duration"')

    const removed = ['Emoji Movie', 'Emoji Movies', 'Word Chain', 'Murder Mystery', 'Treasure Hunt',
      'Word Guessing', 'Quiz Battle', 'Trivia', '20 Questions']
    const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) return name === '__tests__' ? [] : walk(p)
      return /\.(tsx|ts)$/.test(name) ? [p] : []
    })
    const files = walk(join(__dirname, '..', '..'))
    for (const label of removed) {
      const hits = files.filter(f => readFileSync(f, 'utf8').includes(label))
      expect(hits, label).toEqual([])
    }
  })
})
