/**
 * Phase 14.2 — header/list menu containment.
 *
 * Live at 1295x809 the conversation-header More menu (10 items since Phase 30 removed Theme/Auto-translate/Pinned) ran past
 * the viewport bottom with no internal scroll, End after Tab never
 * reached the last item, and Escape returned no visible focus. The
 * conversation-list Actions menu needed two Escapes to close. These
 * tests pin the shared AnchoredMenu contract: fixed viewport-aware
 * position capped at calc(100dvh - top - 12px), keyboard-open focuses
 * the first item, Arrow/Home/End scroll focus into view, and the first
 * capture-phase Escape closes only the menu and refocuses the trigger.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'

vi.mock('../../services/api', () => ({
  convApi: {
    list: vi.fn(async () => ({ success: true, data: [] })),
    archive: vi.fn(async () => ({ success: true, data: {} })),
  },
  extendedApi: { mute: vi.fn(async () => ({ success: true, data: {} })) },
  settingsApi: { get: vi.fn(async () => ({ success: true, data: {} })), update: vi.fn(async () => ({ success: true, data: {} })) },
}))
vi.mock('../LockScreen', () => ({ LockScreen: () => null }))

import { ChatHeader } from '../ChatHeader'
import { ConversationList } from '../ConversationList'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

let host: HTMLDivElement
let root: Root
const scrollIntoView = vi.fn()

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
}

function stubRect(el: HTMLElement, rect: { top: number; bottom: number; left: number; right: number }) {
  el.getBoundingClientRect = () =>
    ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect
}

async function flushFrames() {
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(r))
    await new Promise((r) => requestAnimationFrame(r))
  })
}

function pressKey(key: string) {
  act(() => {
    ;(document.activeElement || document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    )
  })
}

function menuEl() {
  return document.body.querySelector<HTMLElement>('[role="menu"]')
}
function menuItems() {
  return Array.from(menuEl()?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') || [])
}

beforeEach(() => {
  localStorage.clear()
  scrollIntoView.mockClear()
  Element.prototype.scrollIntoView = scrollIntoView
  setViewport(1295, 809)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.querySelectorAll('[role="menu"]').forEach((el) => el.remove())
})

function renderHeader() {
  const conv = {
    id: 7,
    is_group: true,
    title: 'Family',
    avatar_url: null,
    members: [{ user_id: 1 }, { user_id: 2 }],
  } as any
  act(() => {
    root.render(
      React.createElement(ChatHeader, {
        conv,
        currentUserId: 1,
        onInfo: () => {},
        onAi: () => {},
        onTheme: () => {},
        onSettings: () => {},
        onExtras: () => {},
      }),
    )
  })
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="More options"]')!
  stubRect(trigger, { top: 10, bottom: 54, left: 1239, right: 1283 })
  return trigger
}

describe('phase 14.2 conversation header menu', () => {
  it('portals fixed, capped at calc(100dvh - top - 12px), bottom inside viewport', async () => {
    const trigger = renderHeader()
    act(() => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    const menu = menuEl()!
    expect(menu).not.toBeNull()
    expect(host.contains(menu)).toBe(false) // portalled to body
    expect(menuItems()).toHaveLength(10)
    const top = parseFloat(menu.style.top)
    expect(top).toBe(62) // trigger bottom 54 + 8 gap
    // jsdom's CSSOM re-serializes min()/calc(); the source formula
    // calc(100dvh - top - 12px) is pinned by the contract test below.
    expect(menu.style.maxHeight).toContain('100dvh')
    const cap = parseFloat(menu.style.maxHeight.match(/min\((\d+)px/)![1])
    expect(top + cap).toBeLessThanOrEqual(809 - 12)
    expect(menu.className).toContain('anchored-menu')
    expect(menu.className).toContain('kryzen-menu-popover')
  })

  it('short viewport shrinks the cap so the menu scrolls internally', () => {
    setViewport(1295, 500)
    const trigger = renderHeader()
    act(() => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    const menu = menuEl()!
    const top = parseFloat(menu.style.top)
    const cap = parseFloat(menu.style.maxHeight.match(/min\((\d+)px/)![1])
    expect(cap).toBe(500 - 54 - 8 - 12)
    expect(top + cap).toBeLessThanOrEqual(500 - 12)
  })

  it('keyboard open focuses first item; End focuses + scrolls to last; Escape closes once and refocuses trigger', async () => {
    const trigger = renderHeader()
    trigger.focus()
    act(() => {
      // detail 0 = keyboard-activated click (Enter/Space on the button)
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    })
    await flushFrames()
    expect(document.activeElement?.textContent).toContain('AI Assistant')

    pressKey('End')
    expect(document.activeElement?.textContent).toContain('Group info')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })

    pressKey('Home')
    expect(document.activeElement?.textContent).toContain('AI Assistant')
    pressKey('ArrowDown')
    expect(document.activeElement?.textContent).toContain('Settings')

    const shellEscape = vi.fn()
    window.addEventListener('keydown', shellEscape)
    pressKey('Escape')
    window.removeEventListener('keydown', shellEscape)
    expect(shellEscape).not.toHaveBeenCalled() // one layer only
    expect(menuEl()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await flushFrames()
    expect(document.activeElement).toBe(trigger)
  })

  it('mouse open keeps focus on trigger; ArrowDown enters menu; Tab closes and refocuses', async () => {
    const trigger = renderHeader()
    trigger.focus()
    act(() => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    await flushFrames()
    expect(document.activeElement).toBe(trigger)
    pressKey('ArrowDown')
    expect(document.activeElement?.textContent).toContain('AI Assistant')
    pressKey('Tab')
    expect(menuEl()).toBeNull()
    await flushFrames()
    expect(document.activeElement).toBe(trigger)
  })
})

function renderList() {
  const conv = {
    id: 3,
    is_group: false,
    title: 'Kishore',
    avatar_url: null,
    members: [],
    last_message: null,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    is_archived: false,
  } as any
  act(() => {
    root.render(
      React.createElement(ConversationList, {
        conversations: [conv],
        activeId: null,
        onSelect: () => {},
        search: '',
        onSearch: () => {},
        typingMap: {},
        currentUserId: 999,
        loading: false,
      }),
    )
  })
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Kishore"]')!
  stubRect(trigger, { top: 120, bottom: 164, left: 300, right: 344 })
  return trigger
}

describe('phase 14.2 conversation-list Actions menu', () => {
  it('first Escape closes it (focus on trigger) without reaching the shell, and refocuses trigger', async () => {
    const trigger = renderList()
    trigger.focus()
    act(() => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
    })
    expect(menuEl()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(trigger)

    const shellEscape = vi.fn()
    window.addEventListener('keydown', shellEscape)
    pressKey('Escape')
    window.removeEventListener('keydown', shellEscape)
    expect(shellEscape).not.toHaveBeenCalled()
    expect(menuEl()).toBeNull() // closed on the FIRST Escape
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await flushFrames()
    expect(document.activeElement).toBe(trigger)
  })

  it('keyboard open focuses Pin; End reaches Archive; Escape refocuses trigger', async () => {
    const trigger = renderList()
    trigger.focus()
    act(() => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }))
    })
    await flushFrames()
    expect(document.activeElement?.textContent).toContain('Pin')
    pressKey('End')
    expect(document.activeElement?.textContent).toContain('Archive')
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    pressKey('Escape')
    expect(menuEl()).toBeNull()
    await flushFrames()
    expect(document.activeElement).toBe(trigger)
  })
})

describe('phase 14.2 similar header/sidebar menus (contracts)', () => {
  it('sidebar menu uses AnchoredMenu with keyboard-open detection (it had no Escape before)', () => {
    const sidebar = read('src/components/ChatSidebar.tsx')
    expect(sidebar).toContain('AnchoredMenu')
    expect(sidebar).toContain('e.detail === 0')
    expect(sidebar).not.toContain('absolute right-0 top-full')
  })

  it('header and list menus no longer use absolute top-full positioning', () => {
    expect(read('src/components/ChatHeader.tsx')).not.toContain('absolute right-0 top-full')
    expect(read('src/components/ConversationList.tsx')).not.toContain("window.addEventListener('keydown', onKey)")
  })

  it('AnchoredMenu: capture Escape via shared stack, visible focus return, dvh cap', () => {
    const anchored = read('src/components/AnchoredMenu.tsx')
    expect(anchored).toContain('useEscapeKey(closeAndRestoreFocus, open)')
    expect(anchored).toContain('focusVisible: true')
    expect(anchored).toContain('preventScroll: true')
    expect(anchored).toContain('calc(100dvh - ${pos.top}px - 12px - env(safe-area-inset-bottom, 0px))')
    expect(anchored).toContain('createPortal(')
  })

  it('channel/community header menus cap below their header and return visible focus', () => {
    const css = read('src/index.css')
    const block = css.slice(css.indexOf('Phase 14.2'), css.indexOf('Phase 11 — Kryzen AI'))
    expect(block).toContain('.channels-menu, .communities-menu')
    expect(block).toContain('max-height: calc(100dvh - 76px)')
    expect(block).toContain('.anchored-menu')
    expect(block).toContain('overflow-y: auto')
    expect(block).toContain('scrollbar-width: thin')
    for (const file of ['ChannelsPanel', 'CommunitiesPanel']) {
      expect(read(`src/components/${file}.tsx`)).toContain('focusVisible: true')
    }
  })
})
