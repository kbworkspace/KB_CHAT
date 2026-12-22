import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { menuPositionForAnchor } from '../../utils/menuPosition'

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8')

describe('Phase 15.1 gesture fixes', () => {
  it('Refresh chats is a visible labelled button with busy state, not mobile-menu only', () => {
    const sidebar = src('src/components/ChatSidebar.tsx')
    expect(sidebar).toContain('className="sidebar-refresh-btn"')
    expect(sidebar).toContain("aria-label=\"Refresh chats\"")
    expect(sidebar).toContain('aria-busy={refreshingChats || loadingConvs}')
    expect(sidebar).toContain('handleRefreshChats')
    // Not hidden behind a breakpoint class.
    expect(sidebar).not.toContain('sidebar-refresh-btn hidden')
    const guide = src('src/components/settings/WhatsAppSettings.tsx')
    expect(guide).toContain('Refresh chats button above the chat list')
    expect(guide).not.toContain('Sidebar ⋮')
  })

  it('row Actions click cannot be swallowed by swipe/long-press', () => {
    const list = src('src/components/ConversationList.tsx')
    const down = list.indexOf("closest('button')) return")
    const arm = list.indexOf('longPress.onPointerDown(e)')
    expect(down).toBeGreaterThan(-1)
    expect(down).toBeLessThan(arm)
    expect(list).toContain('onPointerDown={(e) => e.stopPropagation()}')
    // Phase 15.2: toggle goes through the duplicate-click guard, still
    // functional state so a stale closure cannot reopen/close wrongly.
    expect(list).toContain('toggleMenu(c.id, e.detail === 0)')
    expect(list).toContain('setMenuFor((prev) => (prev === id ? null : id))')
    expect(list).toContain('conv-actions-btn')
    expect(list).not.toContain('sm:opacity-0')
  })

  it('anchored menu measures real height and recomputes on scroll/resize', () => {
    const menu = src('src/components/AnchoredMenu.tsx')
    expect(menu).toContain('measuredHeight')
    expect(menu).toContain('menuRef.current.scrollHeight')
    expect(menu).toContain("window.visualViewport?.addEventListener('scroll', place)")
    expect(menu).toContain('requestAnimationFrame(() => place())')
    expect(menu).toContain('data-placement')
  })

  it('above-placement menu sits adjacent to its trigger, not floating over earlier rows', () => {
    // Row menu: 3 items, real height ~140. Trigger low in the list.
    const pos = menuPositionForAnchor(
      { top: 560, bottom: 604, left: 300, right: 344 },
      { viewportWidth: 1295, viewportHeight: 809, menuWidth: 192, preferredHeight: 140, gap: 8, margin: 12, align: 'end' },
    )
    expect(pos.placement).toBe('below')
    expect(pos.top).toBe(612)
    const above = menuPositionForAnchor(
      { top: 720, bottom: 764, left: 300, right: 344 },
      { viewportWidth: 1295, viewportHeight: 809, menuWidth: 192, preferredHeight: 140, gap: 8, margin: 12, align: 'end' },
    )
    expect(above.placement).toBe('above')
    // Bottom edge exactly one gap above the trigger: adjacent, no float.
    expect(above.top + above.maxHeight).toBe(720 - 8)
    expect(above.left + 192).toBe(344)
  })

  it('CSS reserves Actions space and gives Communities label breathing room', () => {
    const css = src('src/index.css')
    const tail = css.slice(css.indexOf('Phase 15.1'))
    expect(tail).toContain('.phase151-row .conv-item { padding-right: 58px; }')
    expect(tail).toContain('.sidebar-refresh-btn')
    expect(tail).toContain('flex-basis: 132px; width: 132px; padding-inline: 8px;')
    expect(tail).toContain('.desktop-nav-label { font-size: 11px; letter-spacing: 0; padding-inline: 4px;')
  })
})
