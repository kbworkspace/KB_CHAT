/**
 * Phase 15.2 — first-row Actions click determinism + row menu gap.
 *
 * Live: Refresh/Communities/Escape/sections passed, but the first row's
 * Actions mouse click failed 3x in the initial state (worked after AI
 * back/reload), and a lower row's above-placement menu covered its own
 * timestamp. Candidates removed/guarded: boot-splash overlay intercept,
 * hidden swipe-reveal buttons staying hit-testable, duplicate click
 * toggling the menu straight back closed, stale open-menu state, and
 * button-anchored (instead of row-anchored) vertical placement.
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

import { ConversationList } from '../ConversationList'
import { menuPositionForAnchor } from '../../utils/menuPosition'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

let host: HTMLDivElement
let root: Root

function conv(id: number, title: string) {
  return {
    id,
    is_group: false,
    title,
    avatar_url: null,
    members: [],
    last_message: null,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    is_archived: false,
  } as any
}

function stubRect(el: HTMLElement, rect: { top: number; bottom: number; left: number; right: number }) {
  el.getBoundingClientRect = () =>
    ({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect
}

function menuEl() {
  return document.body.querySelector<HTMLElement>('[role="menu"]')
}

/** A real mouse press sequence, as the browser dispatches it. */
function mousePress(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, detail: 1, button: 0 }))
    el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, detail: 1, button: 0 }))
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, button: 0 }))
  })
}

function renderList(activeId: number | null) {
  const onSelect = vi.fn()
  act(() => {
    root.render(
      React.createElement(ConversationList, {
        conversations: [conv(1, 'First'), conv(2, 'Second'), conv(3, 'Kishore')],
        activeId,
        onSelect,
        search: '',
        onSearch: () => {},
        typingMap: {},
        currentUserId: 999,
        loading: false,
      }),
    )
  })
  return onSelect
}

beforeEach(() => {
  localStorage.clear()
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

describe('phase 15.2 first-row Actions click', () => {
  it('opens on the first mouse press in the initial state, conversation open, without selecting the row', () => {
    const onSelect = renderList(1) // first conversation already open
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for First"]')!
    stubRect(trigger, { top: 126, bottom: 170, left: 444, right: 488 })
    mousePress(trigger)
    expect(menuEl()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('opens on the first press with no conversation open too', () => {
    renderList(null)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for First"]')!
    mousePress(trigger)
    expect(menuEl()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })

  it('a duplicated click for the same press does not toggle it straight back closed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    renderList(1)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for First"]')!
    mousePress(trigger)
    expect(menuEl()).not.toBeNull()
    // Duplicate dispatch 30ms later (double-fire): menu stays open.
    vi.setSystemTime(1_000_030)
    mousePress(trigger)
    expect(menuEl()).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // A deliberate later press still toggles closed.
    vi.setSystemTime(1_001_000)
    mousePress(trigger)
    expect(menuEl()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('hidden swipe-reveal actions are not hit-testable; Actions button sits above the row', () => {
    renderList(null)
    const archive = host.querySelector<HTMLButtonElement>('button[aria-label="Archive First"]')!
    const pin = host.querySelector<HTMLButtonElement>('button[aria-label="Pin First"]')!
    expect(archive.parentElement!.style.pointerEvents).toBe('none')
    expect(pin.parentElement!.style.pointerEvents).toBe('none')
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for First"]')!
    expect(trigger.className).toContain('z-10')
    expect(trigger.className).toContain('pointer-events-auto')
  })

  it('boot splash overlay never intercepts presses', () => {
    const css = read('src/index.css')
    const boot = css.slice(css.indexOf('.boot-overlay {'), css.indexOf('.boot-leaving'))
    expect(boot).toContain('pointer-events: none')
  })
})

describe('phase 15.2 row menu placement gap', () => {
  it('lower row: menu bottom clears the row top (timestamp) by at least 6px', () => {
    renderList(null)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Kishore"]')!
    const row = trigger.closest<HTMLElement>('.phase151-row')!
    // Row 640..716, centred 44px button 656..700, timestamp near row top.
    stubRect(row, { top: 640, bottom: 716, left: 132, right: 492 })
    stubRect(trigger, { top: 656, bottom: 700, left: 444, right: 488 })
    mousePress(trigger)
    const menu = menuEl()!
    expect(menu).not.toBeNull()
    expect(menu.dataset.placement).toBe('above')
    const top = parseFloat(menu.style.top)
    const cap = parseFloat(menu.style.maxHeight.match(/min\((\d+)px/)![1])
    expect(top + cap).toBeLessThanOrEqual(640 - 6)
    expect(top).toBeGreaterThanOrEqual(12)
  })

  it('first row: menu top clears the row bottom by at least 6px', () => {
    renderList(1)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Actions for First"]')!
    const row = trigger.closest<HTMLElement>('.phase151-row')!
    stubRect(row, { top: 110, bottom: 186, left: 132, right: 492 })
    stubRect(trigger, { top: 126, bottom: 170, left: 444, right: 488 })
    mousePress(trigger)
    const menu = menuEl()!
    expect(menu.dataset.placement).toBe('below')
    expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(186 + 6)
  })

  it('position math: gap kept above/below a row rect, contained, shift-left when impossible', () => {
    const above = menuPositionForAnchor(
      { top: 640, bottom: 716, left: 444, right: 488 },
      { viewportWidth: 1295, viewportHeight: 809, menuWidth: 192, preferredHeight: 156, gap: 8, margin: 12, align: 'end' },
    )
    expect(above.placement).toBe('above')
    expect(above.top + above.maxHeight).toBeLessThanOrEqual(640 - 6)
    const below = menuPositionForAnchor(
      { top: 110, bottom: 186, left: 444, right: 488 },
      { viewportWidth: 1295, viewportHeight: 809, menuWidth: 192, preferredHeight: 156, gap: 8, margin: 12, align: 'end' },
    )
    expect(below.placement).toBe('below')
    expect(below.top).toBeGreaterThanOrEqual(186 + 6)
    expect(below.top + below.maxHeight).toBeLessThanOrEqual(809 - 12)
    // Viewport too short to keep the gap at minimum height: shift left
    // of the anchor instead of covering it, still contained.
    const squeezed = menuPositionForAnchor(
      { top: 60, bottom: 136, left: 444, right: 488 },
      { viewportWidth: 1295, viewportHeight: 170, menuWidth: 192, preferredHeight: 156, gap: 8, margin: 12, align: 'end' },
    )
    expect(squeezed.left + 192).toBeLessThanOrEqual(444 - 8)
    expect(squeezed.left).toBeGreaterThanOrEqual(12)
    expect(squeezed.top).toBeGreaterThanOrEqual(12)
    expect(squeezed.top + squeezed.maxHeight).toBeLessThanOrEqual(170 - 12)
  })
})
