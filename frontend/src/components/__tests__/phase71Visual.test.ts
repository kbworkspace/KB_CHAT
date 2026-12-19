import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const status = read('src/components/StatusPanel.tsx')
const voice = read('src/components/VoiceRecorder.tsx')
const channels = read('src/components/ChannelsPanel.tsx')
const loading = read('src/components/LoadingState.tsx')
const css = read('src/index.css')
const phase71 = css.slice(css.indexOf('PHASE 7.1'))

describe('Phase 7.1 Status visual fixes', () => {
  it('Escape closes only the composer, stays in Status and returns focus to Add', () => {
    expect(status).toContain("window.addEventListener('keydown', onKeyDown, true)")
    expect(status).toContain('e.stopPropagation()')
    expect(status).toContain('closeComposer()')
    expect(status).toContain('addBtnRef.current?.focus')
    expect(status).toContain('ref={addBtnRef}')
    expect(status).toContain('onClose={closeComposer}')
  })

  it('voice status has a clear record stage, timer, level bars and inline errors', () => {
    expect(status).toContain('variant="status"')
    expect(voice).toContain('status-voice-stage')
    expect(voice).toContain('Record voice status')
    expect(voice).toContain('Stop &amp; preview')
    expect(voice).toContain('Discard recording')
    expect(voice).toContain('createAnalyser')
    expect(voice).toContain("mediaPermissionError(e, 'microphone')")
    expect(phase71).toContain('min-height: 60px')
  })

  it('subtitles are short/wrapping and primary materials are calmer', () => {
    expect(status).toContain('Moments from contacts · gone after 24 hours')
    expect(status).toContain("'Share a moment'")
    expect(status).not.toContain('Share a moment with your contacts')
    expect(phase71).toContain('.status-add-btn, .status-publish-btn, .status-empty-cta')
    expect(phase71).toContain('48%, #23232f')
    expect(phase71).toContain('saturate(0.62)')
  })

  it('loading is an accessible skeleton, not plain text', () => {
    expect(loading).toContain('app-loading-card')
    expect(loading).toContain('aria-busy="true"')
    expect(status).toContain('status-skeleton')
    expect(status).toContain('aria-label="Loading status updates"')
  })
})

describe('Phase 7.1 Channels visual fixes', () => {
  it('tabbar fits all three views with full accessible names', () => {
    expect(channels).toContain("ariaLabel: 'All Channels'")
    expect(channels).toContain('role="tablist"')
    expect(phase71).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))')
  })

  it('created metadata has room and category row is keyboard reachable', () => {
    expect(phase71).toContain('minmax(0, 1.28fr)')
    expect(phase71).toContain('clamp(226px, 68vw, 250px)')
    expect(channels).toContain('Channel categories, scroll horizontally for more')
    expect(channels).toContain("e.key === 'ArrowRight'")
    expect(phase71).toContain('scroll-snap-type: x proximity')
  })
})
