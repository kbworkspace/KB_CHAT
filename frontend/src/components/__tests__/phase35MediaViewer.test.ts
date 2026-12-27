import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')
const page = () => readFileSync(join(__dirname, '..', '..', 'pages', 'ChatPage.tsx'), 'utf8')

describe('Phase 35 media viewer frame', () => {
  const box = src('Lightbox.tsx')

  it('black immersive stage, media contain, top bar back/sender/date/download/forward/overflow', () => {
    expect(box).toContain('kz35-viewer')
    expect(box).toContain('object-contain')
    expect(box).toContain('aria-label="Back"')
    expect(box).toContain('cur.sender')
    expect(box).toContain('cur.dateLabel')
    expect(box).toContain('aria-label="Download"')
    expect(box).toContain('aria-label="Forward"')
    expect(box).toContain('aria-label="More options"')
    expect(box).toContain('safe-area-inset-top')
    expect(box).toContain('safe-area-inset-bottom')
  })

  it('tap toggles chrome, bottom reply pill + quick reactions + picker', () => {
    expect(box).toContain('scheduleChromeToggle')
    expect(box).toContain('kz35-reply-pill')
    expect(box).toContain("react('❤️')")
    expect(box).toContain("react('🙏')")
    expect(box).toContain('aria-label="More reactions"')
    expect(box).toContain('MORE_REACTIONS')
    expect(box).toContain('cur.caption')
    expect(box).toContain('cur.reactionSummary')
  })

  it('video custom controls: center play, seek, elapsed/total, speed, mute, fullscreen, auto-hide', () => {
    expect(box).toContain('kz35-center-play')
    expect(box).toContain('aria-label="Seek"')
    expect(box).toContain('fmtClock(vTime)')
    expect(box).toContain('fmtClock(vDur)')
    expect(box).toContain('SPEEDS = [0.5, 1, 1.5, 2]')
    expect(box).toContain('Mute video')
    expect(box).toContain('requestFullscreen')
    expect(box).toContain('Auto-hide chrome while a video is playing')
    expect(box).not.toContain('controls autoPlay')
  })

  it('photo zoom/pinch/pan/double-tap/swipe preserved', () => {
    expect(box).toContain('Double-tap toggles zoom')
    expect(box).toContain('clampPan')
    expect(box).toContain('pageSwipeDecision')
    expect(box).not.toContain('Zoom in') // Phase 37: pinch replaces zoom buttons
    expect(box).toContain('aria-label="Previous media"')
    expect(box).toContain('aria-label="Next media"')
  })

  it('view-once restrictions: no download/share/forward/save when restricted', () => {
    expect(box).toContain('const restricted = !!cur?.noDownload')
    expect(box).toContain('{!restricted && (')
    expect(box).toContain("controlsList={restricted ? 'nodownload' : undefined}")
    expect(box).toContain('View-once media — download and sharing are off.')
    // No fake add-to-status/highlight action.
    expect(box).not.toContain('Add to status')
    expect(box).not.toContain('Add to highlight')
  })

  it('inner layers consume Escape first', () => {
    expect(box).toContain('useEscapeKey(() => setPickerOpen(false), pickerOpen)')
    expect(box).toContain('useEscapeKey(() => setMenuOpen(false), menuOpen)')
    expect(box).toContain('useEscapeKey(() => setDetailsOpen(false), detailsOpen)')
  })

  it('actions wired through ChatModals to existing ChatPage handlers', () => {
    const modals = src('ChatModals.tsx')
    expect(modals).toContain('onReply={onViewerReply}')
    expect(modals).toContain('onReact={onViewerReact}')
    expect(modals).toContain('onForward={onViewerForward}')
    const p = page()
    expect(p).toContain('handleViewerReply')
    expect(p).toContain('replyTargetForMessage(m, {')
    expect(p).toContain('onViewerReact={handleViewerReact}')
    expect(p).toContain('viewerIsSaved={(id: number) => savedIds.has(id)}')
  })

  it('MessageBubble passes msgId, dateLabel and reaction summary', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('msgId: msg.id')
    expect(bubble).toContain('dateLabel:')
    expect(bubble).toContain('reactionSummary:')
    expect(bubble).toContain('mediaGated') // data-saver untouched
  })

  it('css: 44px targets, gold seek, reduced motion', () => {
    const css = src('phase35-media-viewer.css')
    expect(css).toContain('min-width: 44px; min-height: 44px')
    expect(css).toContain('.kz35-seek')
    expect(css).toContain('#d9a94f')
    expect(css).toContain('prefers-reduced-motion')
    expect(box).toContain("import './phase35-media-viewer.css'")
  })
})
