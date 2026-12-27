import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  MOTION, pageSwipeDecision, rubberBand, sheetDragDecision,
  swipeReplyDecision, withViewTransition,
} from '../../utils/motion'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const css = read('../../index.css')
const phase14 = css.slice(css.indexOf('Phase 14 — premium gestures'))

describe('Phase 14 gesture math', () => {
  it('rubber-bands past the limit and resists backwards drags', () => {
    expect(rubberBand(40)).toBe(40)
    expect(rubberBand(188)).toBeCloseTo(123)
    expect(rubberBand(-20)).toBeCloseTo(-7)
  })

  it('swipe reply needs horizontal intent; flick commits, scroll never does', () => {
    expect(swipeReplyDecision(70, 8, 400).commit).toBe(true)
    expect(swipeReplyDecision(40, 6, 60).commit).toBe(true) // velocity flick
    expect(swipeReplyDecision(40, 6, 900).commit).toBe(false)
    expect(swipeReplyDecision(80, 90, 100).commit).toBe(false) // vertical scroll
    expect(swipeReplyDecision(-80, 0, 100).offset).toBe(0)
    expect(swipeReplyDecision(28, 4, 900).progress).toBeCloseTo(0.5)
  })

  it('sheet drag dismisses on distance or velocity, snaps back otherwise', () => {
    expect(sheetDragDecision(130, 900).commit).toBe(true)
    expect(sheetDragDecision(50, 70).commit).toBe(true)
    expect(sheetDragDecision(50, 900).commit).toBe(false)
    expect(sheetDragDecision(-30, 100).commit).toBe(false)
  })

  it('page swipe is directional and jitter-safe', () => {
    expect(pageSwipeDecision(-90, 10, 300)).toBe('next')
    expect(pageSwipeDecision(90, 10, 300)).toBe('prev')
    expect(pageSwipeDecision(-30, 5, 50)).toBeNull()
    expect(pageSwipeDecision(-90, 90, 100)).toBeNull()
  })

  it('view transition falls back instantly without support', () => {
    const update = vi.fn()
    withViewTransition(update)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('motion tokens are spring-like and bounded', () => {
    expect(MOTION.base).toBeLessThanOrEqual(300)
    expect(MOTION.spring).toContain('cubic-bezier')
  })
})

describe('Phase 14 wiring contracts', () => {
  it('CSS has tokens, press, hover-fine, view transitions, prefs, forced colours', () => {
    for (const needle of [
      '--motion-base', '--ease-spring', '--press-scale: 0.98',
      '@media (hover: hover) and (pointer: fine)',
      '::view-transition-new(root)',
      'html[data-reduce-motion="true"]',
      'html[data-reduce-transparency="true"]',
      'html[data-larger-text="true"]',
      '@media (prefers-reduced-transparency: reduce)',
      '@media (forced-colors: active)',
      '.skip-link', '.msg-swipe-reply-icon', '.bottom-sheet.dragging',
    ]) expect(phase14).toContain(needle)
    // Closed sheet must never be animated open by the dialog rule.
    expect(phase14).toContain('[role="dialog"]:not(.bottom-sheet)')
  })

  it('settings toggles are real device-only keys with apply path', () => {
    const store = read('../../store/settings.ts')
    const ui = read('../settings/WhatsAppSettings.tsx')
    for (const key of ['reduce_motion', 'reduce_transparency', 'larger_text']) {
      expect(store).toContain(key)
      expect(ui).toContain(`k="${key}"`)
    }
    expect(store).toContain('applyAccessibilityPrefs')
    expect(ui).toContain('button alternative')
  })

  it('gestures keep visible alternatives and cancel paths', () => {
    const bubble = read('../MessageBubble.tsx')
    expect(bubble).toContain('swipeReplyDecision')
    expect(bubble).toContain('useLongPress')
    expect(bubble).toContain('onTouchCancel={resetSwipe}')
    expect(bubble).toContain('More message actions')
    const sheet = read('../BottomSheet.tsx')
    expect(sheet).toContain('onPointerCancel')
    expect(sheet).toContain('sheetDragDecision')
    expect(sheet).toContain('aria-label="Close"')
    const status = read('../StatusViewer.tsx')
    expect(status).toContain('pageSwipeDecision')
    expect(status).toContain('Previous status')
    const lightbox = read('../Lightbox.tsx')
    expect(lightbox).toContain('Double-tap toggles zoom')
    expect(lightbox).not.toContain('Zoom in') // Phase 37: pinch replaces zoom buttons
  })

  it('chat shell has skip link, landmark target and view transitions', () => {
    const page = read('../../pages/ChatPage.tsx')
    expect(page).toContain('Skip to conversation')
    expect(page).toContain('id="main-content"')
    expect(page).toContain('withViewTransition')
  })
})
