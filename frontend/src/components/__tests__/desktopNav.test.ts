// Phase 9.2: desktop main navigation. The bottom bar is CSS-hidden at
// >=1024px, so without the rail Status/Communities/Channels/AI were
// unreachable on desktop. These tests pin the shared item set, active
// state, single-nav-per-breakpoint mounting, panel column layout, and
// command-palette navigation entries.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { DesktopNav, MobileNav, NAV_TABS, type NavTab } from '../MobileNav'
import { buildCommands, CommandPalette } from '../CommandPalette'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const css = read('src/index.css')
const chatPage = read('src/pages/ChatPage.tsx')
const sidebar = read('src/components/ChatSidebar.tsx')
const aiPage = read('src/pages/KBAIPage.tsx')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function renderNav(kind: 'desktop' | 'mobile', active: NavTab | null, onTabChange = (_t: NavTab) => {}) {
  const Nav = kind === 'desktop' ? DesktopNav : MobileNav
  act(() => {
    root.render(React.createElement(Nav, { active, onTabChange, unreadCounts: { chats: 3 } }))
  })
  return Array.from(host.querySelectorAll<HTMLButtonElement>('[data-nav-tab]'))
}

describe('Phase 9.2 desktop navigation rail', () => {
  it('shares one item set/order with the mobile bar, all sections reachable', () => {
    expect(NAV_TABS.map(t => t.id)).toEqual(['chats', 'status', 'calls', 'communities', 'channels', 'ai'])
    expect(NAV_TABS.map(t => t.label)).toEqual(['Chats', 'Status', 'Calls', 'Communities', 'Channels', 'AI'])
    const desktop = renderNav('desktop', 'communities')
    expect(desktop.map(b => b.dataset.navTab)).toEqual(NAV_TABS.map(t => t.id))
    // Visible labels, not tooltip-only.
    expect(desktop.map(b => b.textContent?.trim())).toEqual(
      expect.arrayContaining(['Chats3', 'Status', 'Calls', 'Communities', 'Channels', 'AI']),
    )
    const mobile = renderNav('mobile', 'communities')
    expect(mobile.map(b => b.dataset.navTab)).toEqual(NAV_TABS.map(t => t.id))
  })

  it('marks only the active section with aria-current and shows the unread badge', () => {
    const buttons = renderNav('desktop', 'status')
    const current = buttons.filter(b => b.getAttribute('aria-current') === 'page')
    expect(current).toHaveLength(1)
    expect(current[0].dataset.navTab).toBe('status')
    expect(current[0].className).toContain('active')
    const chats = buttons.find(b => b.dataset.navTab === 'chats')!
    expect(chats.getAttribute('aria-label')).toBe('Chats, 3 unread')
    expect(chats.querySelector('.desktop-nav-badge')?.textContent).toBe('3')
  })

  it('no section is current while a non-nav panel (Settings/Profile) is open', () => {
    const buttons = renderNav('desktop', null)
    expect(buttons.some(b => b.getAttribute('aria-current') === 'page')).toBe(false)
  })

  it('clicking each rail item switches to that section', () => {
    const seen: NavTab[] = []
    const buttons = renderNav('desktop', 'chats', t => seen.push(t))
    act(() => { buttons.forEach(b => b.click()) })
    expect(seen).toEqual(['chats', 'status', 'calls', 'communities', 'channels', 'ai'])
  })

  it('ChatPage mounts exactly one main nav per breakpoint', () => {
    expect(chatPage).toContain('{isDesktop && (')
    expect(chatPage).toContain('<DesktopNav')
    expect(chatPage).toContain("{!isDesktop && (!currentConversationId || mobileView === 'list') && (")
    expect(chatPage).toContain('<MobileNav')
    // CSS guards agree with the JS breakpoint (isDesktop = width >= 1024).
    expect(chatPage).toContain('const isDesktop = winWidth >= 1024')
    expect(css).toContain('@media (max-width: 1023.5px) {\n  .desktop-nav { display: none !important; }')
    const desktopBlock = css.slice(css.indexOf('Phase 9.2'), css.indexOf('Phase 10 — Channels'))
    expect(desktopBlock).toContain('@media (min-width: 1024px)')
    expect(desktopBlock).toContain('.bottom-nav { display: none !important; }')
    expect(desktopBlock).toContain('.desktop-nav {')
    expect(desktopBlock).toContain('display: flex; flex-direction: column;')
  })

  it('rail targets are 44px+ and panels become a capped third column on desktop', () => {
    const block = css.slice(css.indexOf('Phase 9.2'), css.indexOf('Phase 10 — Channels'))
    expect(block).toContain('flex: 0 0 108px; width: 108px;')
    // Phase 10.1: full rail labels fit — no ellipsis truncation.
    expect(block).toContain('.desktop-nav-label { max-width: 100%; white-space: nowrap; }')
    expect(block).not.toContain('text-overflow: ellipsis; white-space: nowrap; }')
    expect(block).toContain('min-height: 56px; min-width: 44px;')
    expect(block).toContain('.chat-shell.has-open-panel .chat-panel { display: none; }')
    expect(block).toContain('.chat-panels-sheet {')
    expect(block).toContain('position: relative; inset: auto;')
    expect(block).toContain('flex: 1 1 auto; min-width: 0;')
    expect(block).toContain('max-width: 980px;')
    expect(block).toContain('.chat-shell { flex-wrap: nowrap; }')
    expect(block).toContain('.chat-shell > .conv-panel { flex: 0 0 360px; width: 360px; min-width: 0; }')
    expect(block).toContain('.chat-shell > .chat-panel { flex: 1 1 auto; min-width: 0; width: auto; }')
    // Accessibility preferences cover the rail.
    expect(block).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(block).toContain('@media (prefers-contrast: more)')
    expect(block).toContain('@media (forced-colors: active)')
    expect(block).toContain('.desktop-nav-item.active, .desktop-nav-badge')
    expect(block).toContain('background: Highlight !important;')
  })

  it('switching is mutually exclusive, Chats returns home, AI routes to /ai', () => {
    const handler = chatPage.slice(chatPage.indexOf('const handleNavTabChange'), chatPage.indexOf('const closeAllPanels'))
    expect(handler).toContain('closeAllPanels()')
    expect(handler).toContain("tab === 'chats'")
    expect(handler).toContain("tab === 'status'")
    expect(handler).toContain('setShowStatus(true)')
    expect(handler).toContain("tab === 'calls'")
    expect(handler).toContain('setShowCalls(true)')
    expect(handler).toContain("tab === 'communities'")
    expect(handler).toContain('setShowCommunities(true)')
    expect(handler).toContain("tab === 'channels'")
    expect(handler).toContain('setShowChannels(true)')
    expect(handler).toContain("tab === 'ai'")
    expect(handler).toContain("nav('/ai')")
    // Active state derives from the open panel; non-nav panels clear it.
    expect(chatPage).toContain('const navActive = showChannels')
    expect(chatPage).toContain('showProfile || showGroupInfo || showSettings')
    // Escape closes panels through closeAllPanels, resetting to Chats.
    const closeAll = chatPage.slice(chatPage.indexOf('const closeAllPanels'), chatPage.indexOf('const closeTopMost'))
    expect(closeAll).toContain("setNavTab('chats')")
    expect(chatPage).toContain('closeAllPanels(); return true')
    // AI page can get back to chats without browser Back.
    expect(aiPage).toContain('aria-label="Back to chats"')
    expect(aiPage).toContain("nav('/chat')")
  })

  it('sidebar no longer owns duplicated Calls/Communities/Channels panel state', () => {
    for (const dead of ['showCalls', 'showCommunities', 'showChannels', 'CallsPanel', 'CommunitiesPanel', 'ChannelsPanel', 'StatusPanel']) {
      expect(sidebar).not.toContain(dead)
    }
  })
})

describe('Phase 9.2 command palette navigation', () => {
  const noop = () => {}
  function commands(overrides: Record<string, () => void> = {}) {
    return buildCommands({
      onNewChat: noop, onNewGroup: noop, onNewStatus: noop, onSettings: noop,
      onSaved: noop, onCalls: noop, onNotifications: noop, onToggleTheme: noop,
      onLogout: noop, ...overrides,
    })
  }

  it('adds Open Chats/Status/Communities/Channels/AI and keeps existing commands', () => {
    const cmds = commands()
    const byId = Object.fromEntries(cmds.map(c => [c.id, c.label]))
    expect(byId['open-chats']).toBe('Open Chats')
    expect(byId['open-status']).toBe('Open Status')
    expect(byId['open-communities']).toBe('Open Communities')
    expect(byId['open-channels']).toBe('Open Channels')
    expect(byId['open-ai']).toBe('Open AI')
    expect(byId['calls']).toBe('Open Calls')
    // Pre-existing commands survive.
    for (const id of ['new-chat', 'new-group', 'new-status', 'saved', 'broadcasts', 'notifications', 'settings', 'theme', 'logout']) {
      expect(byId[id]).toBeTruthy()
    }
  })

  it('navigation entries run their section handler', () => {
    const seen: string[] = []
    const cmds = commands({
      onOpenChats: () => seen.push('chats'),
      onOpenStatus: () => seen.push('status'),
      onOpenCommunities: () => seen.push('communities'),
      onOpenChannels: () => seen.push('channels'),
      onOpenAI: () => seen.push('ai'),
      onCalls: () => seen.push('calls'),
    })
    for (const id of ['open-chats', 'open-status', 'calls', 'open-communities', 'open-channels', 'open-ai']) {
      cmds.find(c => c.id === id)?.action()
    }
    expect(seen).toEqual(['chats', 'status', 'calls', 'communities', 'channels', 'ai'])
  })

  it('synonyms find sections and selecting one closes the palette', () => {
    const seen: string[] = []
    let closed = 0
    const cmds = commands({ onOpenCommunities: () => seen.push('communities') })
    act(() => {
      root.render(React.createElement(CommandPalette, {
        open: true, onClose: () => { closed++ }, commands: cmds,
      }))
    })
    const input = host.querySelector('input[aria-label="Search commands"]') as HTMLInputElement
    const setQuery = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      act(() => {
        setter?.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const labels = () => Array.from(host.querySelectorAll('button')).map(b => b.textContent?.trim())
    setQuery('stories')
    expect(labels()).toContain('Open Status')
    setQuery('assistant')
    expect(labels()).toContain('Open AI')
    setQuery('groups')
    const target = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.trim() === 'Open Communities')!
    expect(target).toBeTruthy()
    act(() => { target.click() })
    expect(seen).toEqual(['communities'])
    expect(closed).toBe(1)
  })
})
