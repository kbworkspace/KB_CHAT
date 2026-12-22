/**
 * Phase 15.3 — first click immediately after initial load.
 *
 * Live (1295x809): lower-row timestamp/Refresh/Communities passed, but
 * the FIRST click on the first row's Actions right after load showed no
 * menu; after reload + wait it passed. Root cause: the boot splash is
 * opaque at z-9999 for ~1.95s (+fade to 2.45s) yet pointer-events-none
 * (Phase 15.2), so the press reached the button and the menu DID open —
 * underneath the splash (AnchoredMenu z-85), invisible. A retry press
 * then hit the menu backdrop/toggle and closed it. Fix: any interaction
 * dismisses the splash on pointerdown/keydown (before click lands), and
 * AnchoredMenu layers above the splash regardless.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, useState } from 'react'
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

import { BootSplash } from '../BootSplash'
import { ConversationList } from '../ConversationList'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
let host: HTMLDivElement
let root: Root

function conv(id: number, title: string) {
  return { id, is_group: false, title, avatar_url: null, members: [], last_message: null, unread_count: 0, is_pinned: false, is_muted: false, is_archived: false } as any
}
function menuEl() { return document.body.querySelector<HTMLElement>('[role="menu"]') }
function mousePress(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, detail: 1, button: 0 }))
    el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, detail: 1, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, button: 0 }))
  })
}

/** App-shaped shell: splash over the list, exactly as on initial load. */
function Shell({ conversations }: { conversations: any[] }) {
  const [boot, setBoot] = useState(true)
  return React.createElement(React.Fragment, null,
    boot && React.createElement(BootSplash, { onDone: () => setBoot(false) }),
    React.createElement(ConversationList, {
      conversations, activeId: 1, onSelect: () => {}, search: '', onSearch: () => {},
      typingMap: {}, currentUserId: 999, loading: false,
    }),
  )
}
function renderShell(conversations = [conv(1, 'Kb'), conv(2, 'Second')]) {
  act(() => { root.render(React.createElement(Shell, { conversations })) })
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  Object.defineProperty(window, 'innerWidth', { value: 1295, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 809, configurable: true })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.body.querySelectorAll('[role="menu"]').forEach((el) => el.remove())
  vi.useRealTimers()
})

describe('phase 15.3 first click after initial load', () => {
  it('first press during the splash dismisses it and opens a visible menu', () => {
    renderShell()
    expect(host.querySelector('.boot-overlay')).not.toBeNull() // splash up, t=0
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Kb"]')!
    mousePress(trigger) // no timer advance: immediately after load
    expect(host.querySelector('.boot-overlay')).toBeNull() // dismissed on pointerdown
    expect(menuEl()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // Menu + backdrop layer above the splash z-9999 even if it were up.
    expect(menuEl()!.className).toContain('z-[10001]')
    const backdrop = [...document.body.querySelectorAll<HTMLElement>('div')].find((d) => d.className.includes('z-[10000]'))
    expect(backdrop).toBeTruthy()
  })

  it('keyboard interaction also dismisses the splash; untouched splash still auto-dismisses', () => {
    renderShell()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })) })
    expect(host.querySelector('.boot-overlay')).toBeNull()
    act(() => { root.render(React.createElement(Shell, { key: 'fresh', conversations: [conv(1, 'Kb')] })) })
    expect(host.querySelector('.boot-overlay')).not.toBeNull()
    act(() => { vi.advanceTimersByTime(2450) })
    expect(host.querySelector('.boot-overlay')).toBeNull()
  })

  it('list fetch re-render replacing rows does not close the just-opened menu', () => {
    renderShell()
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Kb"]')!
    mousePress(trigger)
    expect(menuEl()).not.toBeNull()
    // Fetch lands: brand-new conversation objects, same ids/order.
    renderShell([conv(1, 'Kb'), conv(2, 'Second')])
    expect(menuEl()).not.toBeNull()
    expect(host.querySelector('button[aria-label="Actions for Kb"]')!.getAttribute('aria-expanded')).toBe('true')
  })

  it('splash stays pointer-events-none and below the menu layer in CSS/source', () => {
    const css = read('src/index.css')
    const boot = css.slice(css.indexOf('.boot-overlay {'), css.indexOf('.boot-leaving'))
    expect(boot).toContain('pointer-events: none')
    expect(boot).toContain('z-index: 9999')
    const menu = read('src/components/AnchoredMenu.tsx')
    expect(menu).toContain('z-[10000]')
    expect(menu).toContain('z-[10001]')
  })
})
