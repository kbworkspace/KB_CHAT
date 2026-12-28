// Phase 32 part C: WhatsApp-style assistive ball replacing the header
// New Chat icon + overflow New group entry, with Kron Agent (BrandLogo)
// opening the existing AgentPanel. Ball owns no flows — actions call
// the host handlers exactly.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

import { AssistiveBall } from '../AssistiveBall'

const src = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')
const pageSrc = (rel: string) => readFileSync(join(__dirname, '..', '..', 'pages', rel), 'utf8')

let root: Root | null = null
let host: HTMLDivElement | null = null
async function render(el: React.ReactElement) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(el) })
  return host
}
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  host?.remove()
  root = null; host = null
  vi.clearAllMocks()
})

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}
async function keydown(el: Element, key: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
}

function setup(withAgent = true) {
  const handlers = { onNewChat: vi.fn(), onNewGroup: vi.fn(), onKronAgent: vi.fn() }
  const el = React.createElement(AssistiveBall, withAgent ? handlers : {
    onNewChat: handlers.onNewChat, onNewGroup: handlers.onNewGroup,
  })
  return { handlers, el }
}
const ball = () => host!.querySelector<HTMLButtonElement>('.phase32-ball')!
const items = () => Array.from(host!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
const item = (id: string) => host!.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!

describe('assistive ball expand/collapse', () => {
  it('starts collapsed with menu semantics, expands to labelled actions', async () => {
    const { el } = setup()
    await render(el)
    expect(ball().getAttribute('aria-haspopup')).toBe('menu')
    expect(ball().getAttribute('aria-expanded')).toBe('false')
    expect(items()).toHaveLength(0)

    await click(ball())
    expect(ball().getAttribute('aria-expanded')).toBe('true')
    expect(host!.querySelector('[role="menu"]')).toBeTruthy()
    expect(items().map((i) => i.textContent)).toEqual([
      expect.stringContaining('Kron Agent'),
      expect.stringContaining('New group'),
      expect.stringContaining('New chat'),
    ])
    // Kron Agent carries the origami-bird BrandLogo.
    expect(item('kron-agent').querySelector('.brand-logo svg')).toBeTruthy()
    // Focus lands on the primary action (New chat, closest to the ball).
    expect(document.activeElement).toBe(item('new-chat'))

    await click(ball())
    expect(ball().getAttribute('aria-expanded')).toBe('false')
    expect(items()).toHaveLength(0)
  })

  it('backdrop click closes only the ball and returns focus to it', async () => {
    const { el } = setup()
    await render(el)
    await click(ball())
    const scrim = host!.querySelector('[data-testid="assistive-ball-scrim"]')!
    await click(scrim)
    expect(items()).toHaveLength(0)
    expect(document.activeElement).toBe(ball())
  })

  it('Escape closes only the ball, returns focus, and does not reach window handlers', async () => {
    const { el } = setup()
    await render(el)
    const windowEscape = vi.fn()
    window.addEventListener('keydown', windowEscape)
    try {
      await click(ball())
      await keydown(item('new-chat'), 'Escape')
      expect(items()).toHaveLength(0)
      expect(ball().getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(ball())
      // ChatPage's window Escape (closeTopMost) must not also fire.
      expect(windowEscape).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', windowEscape)
    }
  })

  it('arrow keys walk the actions with wraparound; Home/End jump', async () => {
    const { el } = setup()
    await render(el)
    await click(ball())
    expect(document.activeElement).toBe(item('new-chat'))
    await keydown(item('new-chat'), 'ArrowUp')
    expect(document.activeElement).toBe(item('new-group'))
    await keydown(item('new-group'), 'ArrowUp')
    expect(document.activeElement).toBe(item('kron-agent'))
    await keydown(item('kron-agent'), 'ArrowUp')
    expect(document.activeElement).toBe(item('new-chat'))
    await keydown(item('new-chat'), 'ArrowDown')
    expect(document.activeElement).toBe(item('kron-agent'))
    await keydown(item('kron-agent'), 'End')
    expect(document.activeElement).toBe(item('new-chat'))
    await keydown(item('new-chat'), 'Home')
    expect(document.activeElement).toBe(item('kron-agent'))
  })

  it('ArrowUp on the collapsed ball expands it', async () => {
    const { el } = setup()
    await render(el)
    ball().focus()
    await keydown(ball(), 'ArrowUp')
    expect(items()).toHaveLength(3)
  })
})

describe('assistive ball actions call the existing handlers', () => {
  it.each([
    ['new-chat', 'onNewChat'],
    ['new-group', 'onNewGroup'],
    ['kron-agent', 'onKronAgent'],
  ] as const)('%s fires %s once and collapses', async (id, handler) => {
    const { handlers, el } = setup()
    await render(el)
    await click(ball())
    await click(item(id))
    expect(handlers[handler]).toHaveBeenCalledTimes(1)
    for (const [name, fn] of Object.entries(handlers)) {
      if (name !== handler) expect(fn).not.toHaveBeenCalled()
    }
    expect(items()).toHaveLength(0)
    expect(ball().getAttribute('aria-expanded')).toBe('false')
  })

  it('without an agent handler the Kron Agent action is omitted, not dead', async () => {
    const { el } = setup(false)
    await render(el)
    await click(ball())
    expect(items().map((i) => i.dataset.action)).toEqual(['new-group', 'new-chat'])
  })
})

describe('phase32 wiring in sidebar / ChatPage / CSS', () => {
  const sidebar = src('ChatSidebar.tsx')
  const chatPage = pageSrc('ChatPage.tsx')
  const css = src('phase32-ball.css')
  const palette = src('CommandPalette.tsx')

  it('old header New Chat icon and overflow New group entry are gone', () => {
    expect(sidebar).not.toContain('aria-label="New Chat"')
    expect(sidebar).not.toContain('menuFire(() => setShowNewGroup(true))')
  })

  it('ball reuses the existing new-chat / new-group surfaces', () => {
    expect(sidebar).toContain('<AssistiveBall')
    expect(sidebar).toContain('onNewChat={openNewChat}')
    expect(sidebar).toContain('onNewGroup={openNewGroup}')
    // Phase 39: both entries open the NewChatSheet at their tab.
    expect(sidebar).toContain("setSheet({ open: true, tab: 'chat' })")
    expect(sidebar).toContain("setSheet({ open: true, tab: 'group' })")
    // Command-palette path into the same group form stays.
    expect(sidebar).toContain("window.addEventListener('kb:new-group'")
    expect(palette).toContain("id: 'new-chat'")
    expect(palette).toContain("id: 'new-group'")
  })

  it('Kron Agent opens the existing AgentPanel, same as ChatView onAgent', () => {
    expect(sidebar).toContain('onKronAgent={onKronAgent}')
    expect(chatPage).toContain('onKronAgent={() => { closeAllPanels(); setShowAgentPanel(true) }}')
    expect(chatPage).toContain('onAgent={() => { closeAllPanels(); setShowAgentPanel(true) }}')
  })

  it('ball hides with the list on mobile and clears nav + safe areas', () => {
    // Sidebar (and ball) unmounts when a conversation opens on mobile.
    expect(chatPage).toContain("const showSidebar = isDesktop || mobileView === 'list'")
    expect(css).toContain('var(--bottom-nav-height')
    expect(css).toContain('var(--safe-bottom')
    expect(css).toContain('var(--safe-right')
    // Desktop: inside the sidebar column, no bottom-nav offset.
    expect(css).toContain('@media (min-width: 1024px)')
    // Below panels/modals (z-50) so it never covers an open panel.
    expect(css).toContain('z-index: 30')
  })

  it('expanded menu paints no popover rectangle behind the pills (Phase 33)', () => {
    // Global [role="menu"] paint must be overridden for the ball menu.
    expect(css).toContain('.phase32-ball-wrap .phase32-ball-menu')
    expect(css).toContain('background: transparent')
  })

  it('touch targets and reduced motion', () => {
    expect(css).toContain('width: 56px')
    expect(css).toContain('height: 56px')
    expect(css).toContain('min-height: 52px')
    expect(css).toContain('width: 48px')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
  })
})
