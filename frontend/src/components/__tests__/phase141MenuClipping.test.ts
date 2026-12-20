import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const css = read('src/index.css')
const block = css.slice(css.indexOf('Phase 14.1'), css.indexOf('Phase 11 — Kryzen AI'))

describe('phase 14.1 menu clipping', () => {
  it('caps every menu at 100dvh minus margins with a visible thin scrollbar', () => {
    expect(block).toContain('[role="menu"], [role="listbox"], .kryzen-menu-popover')
    expect(block).toContain('max-height: calc(100dvh - 24px)')
    expect(block).toContain('overflow-y: auto')
    expect(block).toContain('scrollbar-width: thin')
    expect(block).toContain('rgba(255, 255, 255, 0.45)')
    expect(block).toContain('overscroll-behavior: contain')
  })

  it('uses a solid menu material with no backdrop bleed-through', () => {
    expect(block).toContain('.kryzen-dropdown-glass')
    expect(block).toMatch(/\.kryzen-dropdown-glass \{\n  background: #17171f;\n  backdrop-filter: none;/)
  })

  it('menu enter motion ends at transform none, fill backwards only', () => {
    expect(css).toContain('@keyframes phase14-menu-in')
    expect(css).toMatch(/@keyframes phase14-menu-in \{[\s\S]*?to \{ opacity: 1; transform: none; \}/)
    expect(block).toContain('animation-fill-mode: backwards')
  })

  it('message menu asks for its full 13-item height and scrolls focus into view', () => {
    const bubble = read('src/components/MessageBubble.tsx')
    expect(bubble).toContain('preferredHeight: 640')
    expect(bubble).toContain('kryzen-menu-popover')
    expect(bubble).toContain("scrollIntoView({ block: 'nearest' })")
  })

  it('header, sidebar, channel and community menus share popover + keyboard nav', () => {
    // Phase 14.2: header/sidebar menus moved into the shared AnchoredMenu
    // (portal + fixed viewport positioning + keyboard nav); channel and
    // community menus keep the popover class + shared keyboard handler.
    for (const file of ['ChatHeader', 'ChatSidebar']) {
      const src = read(`src/components/${file}.tsx`)
      expect(src).toContain('AnchoredMenu')
    }
    for (const file of ['ChannelsPanel', 'CommunitiesPanel']) {
      const src = read(`src/components/${file}.tsx`)
      expect(src).toContain('kryzen-menu-popover')
      expect(src).toContain('onKeyDown={handleMenuKeyDown}')
    }
    const anchored = read('src/components/AnchoredMenu.tsx')
    expect(anchored).toContain('kryzen-menu-popover')
    expect(anchored).toContain('focusMenuItem')
    const helper = read('src/utils/menuKeyboard.ts')
    expect(helper).toContain("scrollIntoView({ block: 'nearest' })")
  })

  it('conversation row menu portals to body with fixed viewport positioning', () => {
    const list = read('src/components/ConversationList.tsx')
    expect(list).toContain('AnchoredMenu')
    const anchored = read('src/components/AnchoredMenu.tsx')
    expect(anchored).toContain('createPortal(')
    expect(anchored).toContain('menuPositionForAnchor')
    expect(anchored).toContain('kryzen-menu-popover')
  })

  it('rail is wide enough for the selected Communities label', () => {
    expect(block).toContain('.desktop-nav.desktop-nav { flex-basis: 124px; width: 124px; padding-inline: 6px; }')
    expect(block).toContain('.desktop-nav-label { font-size: 11px;')
    expect(block).not.toMatch(/\.desktop-nav-label \{[^}]*ellipsis/)
  })

  it('category rows hide the scrollbar but keep scroll + edge fade', () => {
    expect(block).toContain('.channels-category-row, .channels-chip-row, .channel-filter-row')
    expect(block).toContain('scrollbar-width: none')
    expect(block).toContain('mask-image: linear-gradient(90deg')
  })

  it('clear-search focus ring is inset', () => {
    expect(block).toContain('.settings13-search button:focus-visible')
    expect(block).toContain('outline-offset: -2px')
  })

  it('bottom-sheet scrim closes on click everywhere it is used', () => {
    for (const file of ['BottomSheet', 'IcebreakerSheet', 'ReportDialog']) {
      expect(read(`src/components/${file}.tsx`)).toContain('bottom-sheet-overlay')
      expect(read(`src/components/${file}.tsx`)).toMatch(/bottom-sheet-overlay[^>]*onClick=\{onClose\}/)
    }
  })
})
