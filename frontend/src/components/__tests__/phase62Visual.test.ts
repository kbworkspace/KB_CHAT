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
  it('trending row is a labelled, focusable, drag/keyboard scroll region', () => {
    const panel = read('src/components/ChannelsPanel.tsx')
    expect(panel).toContain('data-testid="channel-card-row"')
    expect(panel).toContain('aria-label="Trending channels, scroll horizontally for more"')
    expect(panel).toContain('tabIndex={0}')
    expect(panel).toContain('onCardRowPointerMove')
    expect(panel).toContain('onCardRowKeyDown')
    expect(phase62).toContain('scroll-snap-type: x proximity')
    expect(phase62).toContain('user-select: none')
    expect(phase62).toContain('touch-action: pan-x pan-y')
    expect(phase62).toContain('.channel-meta-grid')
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
  it('brand logo paints an inline SVG before the PNG loads', () => {
    const logo = read('src/components/BrandLogo.tsx')
    expect(logo).toContain('<svg')
    expect(logo).toContain('brand-logo-img')
    expect(logo).toContain('onLoad')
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
