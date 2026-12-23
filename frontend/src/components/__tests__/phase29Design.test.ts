/** Phase 29: premium design language across all panels (source contract). */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const src = join(__dirname, '..', '..')
const read = (p: string) => readFileSync(join(src, p), 'utf8')
const css = read('index.css')

describe('phase29 design tokens', () => {
  it('defines gold/aurora/glass tokens and core classes', () => {
    for (const t of ['--kz-gold', '--kz-aurora', '--kz-facets', '.kz29-panel',
      '.kz29-hero', '.kz29-avatar-ring', '.kz29-quick', '.kz29-card',
      '.kz29-menu-item', '.kz29-icon-tile', '.kz29-stat', '.kz29-bar',
      '.kz29-poll-option', '.kz29-date-badge', '.kz29-swatch', '.kz29-cta',
      '.kz29-empty', '.kz29-skeleton']) expect(css).toContain(t)
  })
  it('respects light theme, high contrast, reduce motion, forced colors', () => {
    expect(css).toContain('html[data-theme="light"] .kz29-panel')
    expect(css).toContain('html[data-high-contrast="true"]')
    expect(css).toContain('html[data-reduce-motion="true"] .kz29-skeleton')
    expect(css).toContain('@media (forced-colors:active)')
  })
})

describe('phase29 applied everywhere', () => {
  const cases: Record<string, string[]> = {
    'components/UserProfilePanel.tsx': ['kz29-hero', 'kz29-avatar-ring', 'kz29-quick'],
    'components/GroupPanel.tsx': ['kz29-hero', 'kz29-quick'],
    'components/ProfilePanel.tsx': ['kz29-hero', 'kz29-avatar-ring'],
    'components/PollPanel.tsx': ['kz29-poll-option', 'kz29-bar', 'kz29-cta'],
    'components/EventPanel.tsx': ['kz29-date-badge', 'kz29-card'],
    'components/ChatInsights.tsx': ['kz29-stat', 'kz29-bar'],
    'components/ChatHeader.tsx': ['kz29-menu', 'kz29-menu-item', 'kz29-icon-tile'],
    'components/ThemePicker.tsx': ['kz29-swatch'],
    'components/LuckyDraw.tsx': ['kz29-hero', 'kz29-cta'],
    'components/ChatPanels.tsx': ['kz29-panel'],
    'pages/UserPage.tsx': ['kz29-panel'],
  }
  for (const [file, classes] of Object.entries(cases)) {
    it(file, () => { const s = read(file); for (const c of classes) expect(s).toContain(c) })
  }
  it('chat home untouched by design phase classes', () => {
    expect(read('components/ChatSidebar.tsx')).not.toContain('kz29-')
  })
})
