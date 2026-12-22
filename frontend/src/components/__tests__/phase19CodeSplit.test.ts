// Phase 19 track A: code-split heavy panels/modals out of the ChatPage
// chunk, with nav intent + idle prefetch so first tap stays instant.
// Pins: no static panel/modal imports in ChatPanels/ChatModals, lazy
// named-export mapping, accessible Suspense fallbacks with a working
// close (except calls), prefetch specifiers matching the lazy chunks,
// and the saveData/2G idle gate.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Spy on the prefetch entry points MobileNav calls, keep the real
// connection gate for unit tests below.
vi.mock('../../utils/prefetchPanels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/prefetchPanels')>()
  return {
    ...actual,
    prefetchNavTab: vi.fn(),
    scheduleIdlePanelPrefetch: vi.fn(() => () => {}),
  }
})

import { DesktopNav, MobileNav } from '../MobileNav'
import {
  prefetchNavTab,
  scheduleIdlePanelPrefetch,
  shouldIdlePrefetch,
  IDLE_PREFETCH_TABS,
} from '../../utils/prefetchPanels'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const chatPanels = read('src/components/ChatPanels.tsx')
const chatModals = read('src/components/ChatModals.tsx')
const mobileNav = read('src/components/MobileNav.tsx')
const prefetch = read('src/utils/prefetchPanels.ts')

const PANELS = [
  'ProfilePanel', 'GroupPanel', 'SettingsPanel', 'NotificationPanel',
  'SavedMessagesPanel', 'RemindersPanel', 'HighlightsPanel', 'ContactsPanel',
  'CommunitiesPanel', 'ChannelsPanel', 'CallsPanel', 'StatusPanel',
  'PollPanel', 'EventPanel', 'ScheduleMessage', 'ChatInsights',
  'AgentPanel', 'Leaderboard', 'ThemePicker',
]

describe('Phase 19 ChatPanels code-split', () => {
  it('no panel is statically imported; every panel is React.lazy', () => {
    for (const name of PANELS) {
      expect(chatPanels).not.toMatch(new RegExp(`^import .* from '\\./${name}'`, 'm'))
      expect(chatPanels).toContain(`import('./${name}')`)
    }
    // Named exports map onto lazy's default contract.
    expect(chatPanels).toContain("import('./StatusPanel').then(m => ({ default: m.StatusPanel }))")
    expect(chatPanels).toContain("import('./SettingsPanel').then(m => ({ default: m.SettingsPanel }))")
    expect(chatPanels).toContain("import('./AgentPanel').then(m => ({ default: m.AgentPanel }))")
  })

  it('fallback is an accessible status with skeleton and a close control', () => {
    expect(chatPanels).toContain('role="status"')
    expect(chatPanels).toContain('aria-busy="true"')
    expect(chatPanels).toContain('aria-label={`Loading ${label}`}')
    expect(chatPanels).toContain('className="skeleton h-16 rounded-xl"')
    expect(chatPanels).toContain('aria-label={`Close ${label}`}')
    expect(chatPanels).toContain('min-w-[44px] min-h-[44px]')
    // Panels still render only while open, so nothing downloads early.
    expect(chatPanels).toContain('if (!anyPanelOpen) return null')
    expect(chatPanels).toContain('{showStatus && <PanelSuspense label="Status" onClose={onClose}>')
    // Header-owning wrappers get the bare skeleton (no duplicate close).
    expect(chatPanels).toContain('<PanelSuspense label="Events" bare>')
  })
})

describe('Phase 19 ChatModals code-split', () => {
  it('Lightbox/CallModal/StatusViewer/CommandPalette are lazy, nothing static', () => {
    for (const name of ['Lightbox', 'CallModal', 'StatusViewer', 'CommandPalette']) {
      expect(chatModals).not.toMatch(new RegExp(`^import .* from '\\./${name}'`, 'm'))
      expect(chatModals).toContain(`import('./${name}')`)
    }
    // buildCommands is built inside the split chunk, not imported statically.
    expect(chatModals).not.toContain("import { CommandPalette, buildCommands }")
    expect(chatModals).toContain('commands={m.buildCommands(actions)}')
    // Palette mounts only while open now.
    expect(chatModals).toContain('{showCommandPalette && (')
  })

  it('modal fallbacks are accessible; call fallback has no dismiss control', () => {
    expect(chatModals).toContain('role="status"')
    expect(chatModals).toContain('aria-busy="true"')
    expect(chatModals).toContain('label="Loading image…" onClose=')
    expect(chatModals).toContain('label="Loading status…" onClose=')
    expect(chatModals).toContain('label="Loading commands…" onClose=')
    const callFallback = chatModals.slice(
      chatModals.indexOf('callModal?.open'),
      chatModals.indexOf('<CallModal'),
    )
    expect(callFallback).toContain('Loading call')
    expect(callFallback).not.toContain('onClose')
  })
})

describe('Phase 19 prefetch wiring', () => {
  it('prefetch specifiers match the lazy panel chunks; AI warms its route', () => {
    for (const name of ['StatusPanel', 'CallsPanel', 'CommunitiesPanel', 'ChannelsPanel']) {
      expect(prefetch).toContain(`import('../components/${name}')`)
      expect(chatPanels).toContain(`import('./${name}')`)
    }
    expect(prefetch).toContain("import('../pages/KBAIPage')")
    expect(IDLE_PREFETCH_TABS).toEqual(['status', 'calls', 'communities', 'channels'])
  })

  it('idle prefetch respects Data Saver and 2G, allows unknown/4G', () => {
    expect(shouldIdlePrefetch(undefined)).toBe(true)
    expect(shouldIdlePrefetch(null)).toBe(true)
    expect(shouldIdlePrefetch({})).toBe(true)
    expect(shouldIdlePrefetch({ saveData: false, effectiveType: '4g' })).toBe(true)
    expect(shouldIdlePrefetch({ saveData: false, effectiveType: '3g' })).toBe(true)
    expect(shouldIdlePrefetch({ saveData: true, effectiveType: '4g' })).toBe(false)
    expect(shouldIdlePrefetch({ saveData: false, effectiveType: '2g' })).toBe(false)
    expect(shouldIdlePrefetch({ saveData: false, effectiveType: 'slow-2g' })).toBe(false)
  })

  it('idle scheduling uses requestIdleCallback with a timeout fallback', () => {
    expect(prefetch).toContain('requestIdleCallback')
    expect(prefetch).toContain('cancelIdleCallback')
    expect(prefetch).toContain('window.setTimeout(run, 2000)')
    expect(prefetch).toContain('if (!shouldIdlePrefetch()) return () => {}')
    // Failed prefetches are swallowed and can retry.
    expect(prefetch).toContain('promise.catch(')
  })

  it('both nav variants prefetch on hover/focus/touch and schedule idle', () => {
    expect(mobileNav).toContain('onMouseEnter: warm, onFocus: warm, onTouchStart: warm')
    expect(mobileNav.match(/\{\.\.\.prefetchHandlers\(tab\.id\)\}/g)).toHaveLength(2)
    expect(mobileNav.match(/\n {2}useIdlePanelPrefetch\(\)/g)).toHaveLength(2)
  })
})

describe('Phase 19 nav prefetch behaviour', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.mocked(prefetchNavTab).mockClear()
    vi.mocked(scheduleIdlePanelPrefetch).mockClear()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('mounting either nav schedules the idle warm-up once', () => {
    act(() => {
      root.render(React.createElement(MobileNav, { active: 'chats', onTabChange: () => {} }))
    })
    expect(scheduleIdlePanelPrefetch).toHaveBeenCalledTimes(1)
    act(() => {
      root.render(React.createElement(DesktopNav, { active: 'chats', onTabChange: () => {} }))
    })
    expect(scheduleIdlePanelPrefetch).toHaveBeenCalledTimes(2)
  })

  it('hover, focus and touch on a tab prefetch that tab; click still works', () => {
    const seen: string[] = []
    act(() => {
      root.render(React.createElement(MobileNav, {
        active: 'chats',
        onTabChange: (t: string) => seen.push(t),
      }))
    })
    const status = host.querySelector<HTMLButtonElement>('[data-nav-tab="status"]')!
    act(() => {
      status.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))
    })
    expect(prefetchNavTab).toHaveBeenCalledWith('status')

    vi.mocked(prefetchNavTab).mockClear()
    const calls = host.querySelector<HTMLButtonElement>('[data-nav-tab="calls"]')!
    act(() => { calls.focus() })
    expect(prefetchNavTab).toHaveBeenCalledWith('calls')

    vi.mocked(prefetchNavTab).mockClear()
    const channels = host.querySelector<HTMLButtonElement>('[data-nav-tab="channels"]')!
    act(() => {
      channels.dispatchEvent(new Event('touchstart', { bubbles: true }))
    })
    expect(prefetchNavTab).toHaveBeenCalledWith('channels')

    // Prefetch never swallows the actual navigation click.
    act(() => { status.click() })
    expect(seen).toEqual(['status'])
  })
})
