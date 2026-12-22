/**
 * Phase 6.2 visual-check regressions that live in markup/CSS contracts:
 * scrollable rows, logo fallback, calmer accent materials.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const css = read('src/index.css')
const phase62 = css.slice(css.indexOf('PHASE 6.2'))

describe('Phase 6.2 channels + mood rows', () => {
  it('channels list is honest and reachable (Phase 10 superseded the trending row)', () => {
    const panel = read('src/components/ChannelsPanel.tsx')
    // No inferred trending/featured ranking; most-followed is a plain
    // follower-count sort in a normal vertical list, nothing to drag.
    expect(panel).toContain('Most followed')
    expect(panel).toContain('By follower count')
    expect(panel).not.toContain('Trending')
    expect(panel).toContain('channels-category-row')
    expect(panel).toContain('aria-label="Channel categories"')
  })

  it('mood row is focusable, snap-scrolling and compact on narrow screens', () => {
    const chat = read('src/components/ChatView.tsx')
    expect(chat).toContain('data-testid="mood-status-row"')
    expect(chat).toContain('mood-status-pill')
    expect(phase62).toContain('.mood-status-pill { scroll-snap-align: start;')
    expect(phase62).toContain('@media (max-width: 560px)')
  })
})

describe('Phase 6.2 logo + accent restraint', () => {
  it('brand logo is a pure inline SVG (Phase 16 Kronizen mark, no PNG)', () => {
    const logo = read('src/components/BrandLogo.tsx')
    expect(logo).toContain('<svg')
    expect(logo).toContain('brand-logo-mark')
    expect(logo).not.toContain('.png')
    for (const page of ['LandingPage', 'SignupPage', 'ForgotPasswordPage']) {
      expect(read(`src/pages/${page}.tsx`)).toContain('<BrandLogo')
    }
  })

  it('own bubbles, nav and swatches use calmer mixes; sheet blur is minimal', () => {
    expect(phase62).toContain('color-mix(in srgb, var(--accent-primary) 60%')
    expect(phase62).toContain('.bottom-nav-active-bar')
    expect(phase62).toContain('filter: saturate(0.6)')
    expect(phase62).toContain('backdrop-filter: blur(1px)')
    expect(phase62).toContain('backdrop-filter: blur(6px) saturate(105%)')
    const shared = read('src/components/settings/shared.tsx')
    expect(shared).toContain("color: 'bg-cyan-600'")
    expect(shared).toContain("color: 'bg-fuchsia-700'")
    expect(shared).toContain('settings-theme-btn-active')
  })

  it('toggle knob is clearly inset within its track', () => {
    expect(phase62).toContain('.settings-toggle::after {\n  top: 13px; left: 6px; width: 18px; height: 18px;')
    expect(phase62).toContain('.settings-toggle:checked::after { left: 28px; }')
  })
})
