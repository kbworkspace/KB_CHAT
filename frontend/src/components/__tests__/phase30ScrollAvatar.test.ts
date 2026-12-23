/**
 * Phase 30 — phone scrolling on every panel page + avatar fit.
 * Krishna: "can't scroll some pages incl Settings mobile;
 * profile photo not fit properly."
 * Root cause guarded here: panel roots are flex items of the fixed
 * .chat-panels-sheet with default min-height:auto, so tall panels
 * grew past the sheet and their inner scroller never got a bounded
 * height (page behind can't scroll either). Avatar ring padding
 * shrank photos inside fixed-size boxes.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const phase30 = css.slice(css.indexOf('Phase 30 — phone scrolling'))
const profile = readFileSync(resolve(process.cwd(), 'src/components/ProfilePanel.tsx'), 'utf8')

describe('phase30 scroll', () => {
  it('bounds the sheet and every direct panel root', () => {
    expect(phase30).toContain('.chat-panels-sheet{')
    expect(phase30).toMatch(/\.chat-panels-sheet\{[^}]*max-height:100dvh[^}]*overflow:hidden/)
    expect(phase30).toMatch(/\.chat-panels-sheet>\*\{[^}]*min-height:0[^}]*max-height:100%/)
  })

  it('covers Settings, Profile, Status, Calls, Communities, Channels, AI scroll regions', () => {
    for (const cls of ['.settings-scroll', '.profile-scroll', '.status-scroll',
      '.calls-scroll', '.communities-scroll', '.channels-scroll',
      '.channels-detail-scroll', '.ai-scroll', '.ai-panel-scroll',
      '.bottom-sheet', '.kz29-menu']) {
      expect(phase30, cls).toContain(cls)
    }
    // generic in-conversation panels (Polls/Events/Insights/Scheduled/Contact/Group)
    expect(phase30).toContain('.chat-panels-sheet .overflow-y-auto')
  })

  it('scroll regions shrink, momentum-scroll, contain overscroll, pan-y', () => {
    const block = phase30.slice(phase30.indexOf('.chat-panels-sheet .overflow-y-auto'))
    expect(block).toContain('min-height:0')
    expect(block).toContain('-webkit-overflow-scrolling:touch')
    expect(block).toContain('overscroll-behavior:contain')
    expect(block).toContain('touch-action:pan-y')
  })

  it('swipes starting on rows/buttons scroll the panel', () => {
    expect(phase30).toMatch(/\.chat-panels-sheet :where\(button,a/)
    expect(phase30).toContain('touch-action:pan-y')
  })

  it('horizontal chip/card rows keep pan-x pan-y (not trapped)', () => {
    expect(phase30).toContain('.channels-chip-row')
    expect(phase30).toContain('.calls-recents')
    expect(phase30).toContain('touch-action:pan-x pan-y')
  })

  it('bottom clearance uses safe-area; settings page uses dvh', () => {
    expect(phase30).toContain('env(safe-area-inset-bottom,0px)')
    expect(phase30).toMatch(/\.settings13-page,\.settings-page-scroll\{min-height:100dvh\}/)
  })

  it('does not touch the chat message list', () => {
    expect(phase30).not.toContain('.message-list')
    expect(phase30).not.toContain('.conv-list')
  })
})

describe('phase30 avatar fit', () => {
  it('every avatar surface is square, unshrinkable, cover/center', () => {
    for (const cls of ['.conv-avatar', '.chat-header-avatar', '.profile-avatar',
      '.status-avatar', '.calls-avatar', '.communities-avatar',
      '.channels-avatar', '.settings13-avatar']) {
      expect(phase30, cls).toContain(cls)
    }
    expect(phase30).toContain('aspect-ratio:1/1')
    expect(phase30).toContain('object-fit:cover;object-position:center')
    expect(phase30).toContain('border-radius:inherit')
  })

  it('ring is box-shadow, not padding that insets the photo', () => {
    const ring = phase30.slice(phase30.indexOf('.kz29-avatar-ring{'))
    expect(ring.slice(0, 400)).toContain('padding:0')
    expect(ring.slice(0, 400)).toContain('box-shadow:0 0 0 2px')
  })

  it('profile preview is a square crop with a position slider', () => {
    expect(phase30).toMatch(/\.profile-photo-preview\{[^}]*aspect-ratio:1\/1/)
    expect(profile).toContain('profile-photo-preview')
    expect(profile).toContain('aria-label="Photo vertical position"')
    expect(profile).toContain('objectPosition')
    // honest persistence label: device-local only, no backend claim
    expect(profile).toContain('saved on this device only')
    expect(profile).toContain('localStorage')
    // initials fallback intact
    expect(profile).toContain('initials(user.display_name)')
  })
})
