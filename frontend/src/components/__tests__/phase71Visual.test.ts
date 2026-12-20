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
    // Phase 12: subtitle moved to screen-reader description in slim header.
    expect(status).toContain('description="Moments from contacts, gone after 24 hours"')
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

describe('Phase 7.1 Channels visual fixes (superseded by Phase 10)', () => {
  it('segmented views fit with full accessible names and real counts', () => {
    expect(channels).toContain("'Your channels'")
    expect(channels).toContain('channels-segmented')
    expect(channels).toContain('groups.counts[t.id]')
  })

  it('category chips are reachable and detail tabs support arrow keys', () => {
    expect(channels).toContain('aria-label="Channel categories"')
    expect(channels).toContain("e.key === 'ArrowRight'")
    expect(channels).toContain('role="tablist"')
  })
})
