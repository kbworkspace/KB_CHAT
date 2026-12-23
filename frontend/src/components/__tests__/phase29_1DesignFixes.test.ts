/** Phase 29.1: menu fits viewport, no duplicate Polls/Events heading, soft hero. */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { menuPositionForAnchor } from '../../utils/menuPosition'

const src = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(src, p), 'utf8')
const css = read('index.css')

describe('phase29.1 overflow menu fits', () => {
  it('compact 44px rows: all 14 items fit a 719px-tall phone under the header', () => {
    expect(css).toContain('.kz29-menu-item{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:5px 8px;')
    expect(css).toContain('.kz29-menu-item .kz29-icon-tile{width:30px;height:30px;flex-basis:30px')
    // 14 items * 44 + 2 separators (1px + 2*2px margin) + 2*4px menu padding
    const menuHeight = 14 * 44 + 2 * 5 + 8
    const pos = menuPositionForAnchor(
      { top: 8, bottom: 56, left: 320, right: 364 },
      { viewportWidth: 390, viewportHeight: 719, menuWidth: 252, preferredHeight: 680, gap: 8, margin: 12, align: 'end' },
    )
    expect(pos.placement).toBe('below')
    expect(pos.maxHeight).toBeGreaterThanOrEqual(menuHeight)
    expect(pos.top + menuHeight).toBeLessThanOrEqual(719 - 12)
  })
  it('desktop 959px: whole menu visible, last item (Contact info) not clipped', () => {
    const pos = menuPositionForAnchor(
      { top: 8, bottom: 56, left: 1800, right: 1844 },
      { viewportWidth: 1920, viewportHeight: 959, menuWidth: 252, preferredHeight: 680, gap: 8, margin: 12, align: 'end' },
    )
    expect(pos.maxHeight).toBeGreaterThanOrEqual(634)
  })
  it('short viewport: capped inside viewport, internal scroll + safe-area', () => {
    const pos = menuPositionForAnchor(
      { top: 8, bottom: 56, left: 320, right: 364 },
      { viewportWidth: 390, viewportHeight: 568, menuWidth: 252, preferredHeight: 680, gap: 8, margin: 12, align: 'end' },
    )
    expect(pos.top + pos.maxHeight).toBeLessThanOrEqual(568 - 12)
    expect(css).toContain('scroll-padding-block:6px')
    expect(read('components/AnchoredMenu.tsx')).toContain('env(safe-area-inset-bottom, 0px)')
    // End key already scrolls last item into view (menuKeyboard)
    expect(read('utils/menuKeyboard.ts')).toContain("key === 'End'")
  })
  it('header asks for enough preferred height for the compact menu', () => {
    expect(read('components/ChatHeader.tsx')).toContain('preferredHeight={680}')
  })
})

describe('phase29.1 single headings', () => {
  it('Events: only the ChatPanels title, inner panel has no second heading', () => {
    expect(read('components/EventPanel.tsx')).not.toContain('>Events</h3>')
    expect(read('components/EventPanel.tsx')).toContain('aria-label="New event"')
    expect(read('components/ChatPanels.tsx')).toContain('<h3 className="kz29-title">Events</h3>')
  })
  it('Polls: one heading in PollPanel, loading fallback is bare', () => {
    const polls = read('components/PollPanel.tsx')
    expect(polls.match(/> Polls<\/h3>/g)).toHaveLength(1)
    expect(read('components/ChatPanels.tsx')).toContain('<PanelSuspense label="Polls" bare>')
  })
})

describe('phase29.1 hero streak softened', () => {
  it('facet bands are wide and faint, no hard 1% streak', () => {
    expect(css).not.toContain('rgba(255,255,255,.10) 46% 47%')
    expect(css).toContain('linear-gradient(115deg,transparent 0 42%,rgba(255,255,255,.045) 50%,transparent 58%)')
  })
  it('chat home untouched', () => {
    expect(read('components/ChatSidebar.tsx')).not.toContain('kz29-')
  })
})
