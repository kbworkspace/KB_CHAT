import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ROW_REVEAL_LEFT,
  ROW_REVEAL_RIGHT,
  clampPan,
  edgeSwipeBackDecision,
  headerShrinkProgress,
  pinchFontStep,
  pullRefreshDecision,
  rowSwipeDecision,
  sheetSnapDecision,
  staggerDelayMs,
  swipeReactDecision,
  tabSwipeIndex,
  toastSwipeDecision,
  voiceHoldDecision,
} from '../../utils/motion'

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8')

describe('Phase 15 gesture thresholds', () => {
  it('row swipe reveals Pin/Mute right and Archive left, never fires on full swipe', () => {
    expect(rowSwipeDecision(60, 4, 200, 0).snap).toBe(ROW_REVEAL_LEFT)
    expect(rowSwipeDecision(-50, 4, 200, 0).snap).toBe(-ROW_REVEAL_RIGHT)
    expect(rowSwipeDecision(20, 4, 200, 0).snap).toBe(0)
    // Full swipe only rubber-bands past the reveal width.
    const full = rowSwipeDecision(600, 0, 300, 0)
    expect(full.offset).toBeLessThan(ROW_REVEAL_LEFT + 160)
    expect(full.snap).toBe(ROW_REVEAL_LEFT)
    // Vertical intent wins (list scroll).
    expect(rowSwipeDecision(80, 90, 200, 0).snap).toBe(0)
    // Flick commits with less distance.
    expect(rowSwipeDecision(30, 2, 40, 0).snap).toBe(ROW_REVEAL_LEFT)
    // Open row swiped back closes.
    expect(rowSwipeDecision(-100, 2, 200, ROW_REVEAL_LEFT).snap).toBe(0)
  })

  it('message swipe-left commits reactions past threshold or flick', () => {
    expect(swipeReactDecision(-60, 3, 200).commit).toBe(true)
    expect(swipeReactDecision(-30, 3, 200).commit).toBe(false)
    expect(swipeReactDecision(-40, 2, 50).commit).toBe(true)
    expect(swipeReactDecision(-80, 90, 200).commit).toBe(false)
    expect(swipeReactDecision(-200, 0, 200).offset).toBeGreaterThan(-140)
  })

  it('pull-to-refresh commits on distance or flick, downward only', () => {
    expect(pullRefreshDecision(80, 4, 300).commit).toBe(true)
    expect(pullRefreshDecision(40, 4, 300).commit).toBe(false)
    expect(pullRefreshDecision(50, 2, 60).commit).toBe(true)
    expect(pullRefreshDecision(-80, 0, 200).commit).toBe(false)
    expect(pullRefreshDecision(90, 120, 200).commit).toBe(false)
    expect(pullRefreshDecision(300, 0, 300).offset).toBeLessThan(160)
  })

  it('tab swipe clamps at both ends and never wraps', () => {
    expect(tabSwipeIndex(-80, 4, 200, 0, 6)).toBe(1)
    expect(tabSwipeIndex(80, 4, 200, 0, 6)).toBe(0)
    expect(tabSwipeIndex(-80, 4, 200, 5, 6)).toBe(5)
    expect(tabSwipeIndex(80, 4, 200, 5, 6)).toBe(4)
    expect(tabSwipeIndex(-20, 4, 200, 2, 6)).toBe(2)
  })

  it('sheet snap points expand, collapse and close', () => {
    expect(sheetSnapDecision(-80, 200, 'half')).toBe('full')
    expect(sheetSnapDecision(80, 200, 'full')).toBe('half')
    expect(sheetSnapDecision(200, 200, 'full')).toBe('close')
    expect(sheetSnapDecision(140, 200, 'half')).toBe('close')
    expect(sheetSnapDecision(90, 200, 'half')).toBe('half')
    expect(sheetSnapDecision(30, 300, 'half')).toBe('half')
    expect(sheetSnapDecision(30, 300, 'full')).toBe('full')
  })

  it('toast swipe dismiss needs horizontal intent', () => {
    expect(toastSwipeDecision(90, 4, 200)).toBe(true)
    expect(toastSwipeDecision(-90, 4, 200)).toBe(true)
    expect(toastSwipeDecision(30, 4, 300)).toBe(false)
    expect(toastSwipeDecision(90, 120, 200)).toBe(false)
  })

  it('voice hold slide left arms cancel, slide up locks', () => {
    expect(voiceHoldDecision(-90, -10)).toBe('cancel-armed')
    expect(voiceHoldDecision(-10, -90)).toBe('lock')
    expect(voiceHoldDecision(-30, -30)).toBe('hold')
    expect(voiceHoldDecision(0, 0)).toBe('hold')
  })

  it('edge swipe back avoids the OS edge and needs rightward intent', () => {
    expect(edgeSwipeBackDecision(24, 90, 6, 200)).toBe(true)
    expect(edgeSwipeBackDecision(2, 90, 6, 200)).toBe(false)
    expect(edgeSwipeBackDecision(120, 90, 6, 200)).toBe(false)
    expect(edgeSwipeBackDecision(24, 90, 120, 200)).toBe(false)
    expect(edgeSwipeBackDecision(24, 30, 4, 300)).toBe(false)
  })

  it('pinch font step, pan clamp, stagger cap and header shrink', () => {
    expect(pinchFontStep(1.4)).toBe(1)
    expect(pinchFontStep(0.7)).toBe(-1)
    expect(pinchFontStep(1.05)).toBe(0)
    expect(clampPan({ x: 500, y: -500 }, 2, { width: 400, height: 800 })).toEqual({ x: 200, y: -400 })
    expect(clampPan({ x: 50, y: 50 }, 1, { width: 400, height: 800 })).toEqual({ x: 0, y: 0 })
    expect(staggerDelayMs(0)).toBe(0)
    expect(staggerDelayMs(20)).toBe(staggerDelayMs(8))
    expect(headerShrinkProgress(0)).toBe(0)
    expect(headerShrinkProgress(48)).toBeCloseTo(0.5)
    expect(headerShrinkProgress(500)).toBe(1)
  })
})

describe('Phase 15 wiring contracts', () => {
  it('row swipe uses existing APIs with Undo and keeps the Actions menu', () => {
    const list = src('src/components/ConversationList.tsx')
    expect(list).toContain('rowSwipeDecision')
    expect(list).toContain("'Undo'")
    expect(list).toContain('extendedApi.mute')
    expect(list).toContain('convApi.archive')
    expect(list).toContain('ariaLabel="Conversation actions"')
    expect(list).toContain('pullRefreshDecision')
    expect(list).toContain('Refresh chats'.length ? 'onRefresh' : '')
    const sidebar = src('src/components/ChatSidebar.tsx')
    expect(sidebar).toContain('Refresh chats')
    expect(sidebar).toContain('onRefresh')
  })

  it('double-tap hearts through the existing reaction toggle', () => {
    const bubble = src('src/components/MessageBubble.tsx')
    expect(bubble).toContain("onReact(msg.id, '❤️')")
    expect(bubble).toContain('swipeReactDecision')
    expect(bubble).toContain('msg-heart-pop')
  })

  it('motion intensity is a real local setting applied to the root', () => {
    const settings = src('src/store/settings.ts')
    expect(settings).toContain("motion_intensity: 'calm' | 'standard' | 'expressive'")
    expect(settings).toContain('dataset.motionIntensity')
    const ui = src('src/components/settings/WhatsAppSettings.tsx')
    expect(ui).toContain('Motion intensity')
    expect(ui).toContain('Gesture guide')
    expect(ui).toContain('Keyboard shortcuts')
    expect(ui).toContain('k="vibrate_enabled" label="Haptics"')
  })

  it('voice hold, edge back, pinch font and snap points are wired', () => {
    expect(src('src/components/VoiceRecorder.tsx')).toContain('voiceHoldDecision')
    expect(src('src/components/PanelHeader.tsx')).toContain('edgeSwipeBackDecision')
    expect(src('src/components/ChatView.tsx')).toContain('pinchFontStep')
    expect(src('src/components/ChatView.tsx')).toContain('phase15-scroll-progress')
    expect(src('src/components/BottomSheet.tsx')).toContain('sheetSnapDecision')
    expect(src('src/pages/ChatPage.tsx')).toContain('snapPoints')
  })

  it('card long-press and swipe use existing actions only', () => {
    expect(src('src/components/ChannelsPanel.tsx')).toContain('LongPressable')
    expect(src('src/components/CommunitiesPanel.tsx')).toContain('LongPressable')
    expect(src('src/components/CallsPanel.tsx')).toContain('onMessage')
    expect(src('src/components/StatusPanel.tsx')).toContain('LongPressable')
    expect(src('src/components/StatusViewer.tsx')).toContain('goNextPerson')
  })

  it('CSS keeps reduced-motion and calm overrides for Phase 15 motion', () => {
    const css = src('src/index.css')
    expect(css).toContain('.phase15-row-enter')
    expect(css).toContain('html[data-motion-intensity="calm"] .phase15-row-enter')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('html[data-reduce-motion="true"] .phase15-row-enter')
    expect(css).toContain('.bottom-sheet.snap-half')
    expect(css).toContain('.msg-heart-pop')
  })

  it('shared-element avatar names are unique per channel/community', () => {
    expect(src('src/components/ChannelsPanel.tsx')).toContain('channel-avatar-${c.id}')
    expect(src('src/components/CommunitiesPanel.tsx')).toContain('community-avatar-${c.id}')
  })
})
