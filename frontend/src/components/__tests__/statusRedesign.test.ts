/**
 * Phase 7 Status redesign contracts: grouped people, named backgrounds,
 * plain-word audience, reactions, honest own-status footer, and the
 * accessibility-preference CSS. Markup/CSS contracts like Phase 6.2.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const panel = read('src/components/StatusPanel.tsx')
const viewer = read('src/components/StatusViewer.tsx')
const css = read('src/index.css')
// Phase 18 light overrides legitimately restyle chat home; bound the slice.
const phase7 = css.slice(css.indexOf('PHASE 7'), css.indexOf('Phase 18 — full light theme'))

describe('Phase 7 status home', () => {
  it('groups updates by person with segmented unseen rings', () => {
    expect(panel).toContain('groupStatuses(feed.recent, feed.viewed)')
    expect(panel).toContain('SegmentedRing')
    expect(panel).toContain('status-new-pill')
    expect(panel).toContain('New updates')
    expect(panel).toContain('You are all caught up.')
  })

  it('my status shows active count, time left and real view counts', () => {
    expect(panel).toContain('timeLeftLabel(soonestExpiry)')
    expect(panel).toContain('Who viewed this status')
    expect(panel).toContain('No views yet')
  })

  it('composer: named backgrounds, media preview, plain-word audience, inline errors', () => {
    expect(panel).toContain('STATUS_BACKGROUNDS')
    expect(panel).toContain('Background: ${b.label}')
    expect(panel).toContain('URL.createObjectURL')
    expect(panel).toContain('Who can see this?')
    expect(panel).toContain('My contacts')
    expect(panel).toContain('Only me')
    expect(panel).toContain('role="alert"')
    expect(panel).not.toContain('alert(')
    expect(panel).not.toContain('from-violet-600')
    expect(panel).not.toContain('📸')
  })

  it('empty and loading states explain themselves', () => {
    expect(panel).toContain('Nothing new yet')
    expect(panel).toContain('gone after 24 hours')
    expect(panel).toContain('aria-busy="true"')
    expect(panel).toContain('status-skeleton')
  })
})

describe('Phase 7 status viewer', () => {
  it('progress, pause-resume and keyboard behaviour are preserved', () => {
    expect(viewer).toContain('role="progressbar"')
    expect(viewer).toContain('elapsedRef')
    expect(viewer).toContain("e.key === 'Escape'")
    expect(viewer).toContain("e.key === 'ArrowLeft'")
    expect(viewer).toContain('useFocusTrap')
    expect(viewer).toContain('prefers-reduced-motion')
  })

  it('reactions and reply for others; honest footer for own status', () => {
    expect(viewer).toContain('STATUS_REACTIONS')
    expect(viewer).toContain('React with ${label}')
    expect(viewer).toContain('cur.is_own ? (')
    expect(viewer).toContain('No views yet')
    expect(viewer).not.toContain('🎙')
  })

  it('legacy backgrounds resolve to calm colours in the viewer', () => {
    expect(viewer).toContain('resolveStatusBackground(cur.background)')
  })
})

describe('Phase 7 status CSS', () => {
  it('calm named backgrounds exist for every offered colour', () => {
    for (const name of ['midnight', 'violet', 'forest', 'ember', 'ocean', 'plum', 'slate', 'sand']) {
      expect(phase7).toContain(`.status-bg-${name}`)
    }
  })

  it('44px targets and accessibility preferences are covered', () => {
    expect(phase7).toContain('min-height: 44px')
    expect(phase7).toContain('@media (prefers-reduced-motion: reduce)')
    expect(phase7).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(phase7).toContain('@media (prefers-contrast: more)')
    expect(phase7).toContain('@media (forced-colors: active)')
    expect(phase7).toContain('.status-ring-seg-new')
  })

  it('chat home selectors are not restyled by Phase 7', () => {
    expect(phase7).not.toContain('.chat-sidebar')
    expect(phase7).not.toContain('.conversation-list')
    expect(phase7).not.toContain('.composer-')
  })
})
