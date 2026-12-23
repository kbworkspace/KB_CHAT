/** Phase 31: Doodle removed, live-location card mounts, media view polish. */
import { describe, expect, it } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { parseLiveSessionId, liveSessionStatus } from '../../utils/liveLocation'
import { prettyPreview } from '../../utils/messageEffects'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('doodle removed', () => {
  it('no DoodlePad component, entry, or handler remains', () => {
    expect(existsSync(join(__dirname, '..', 'DoodlePad.tsx'))).toBe(false)
    const composer = src('MessageComposer.tsx')
    expect(composer.toLowerCase()).not.toContain('doodle')
  })
  it('old doodle image messages still render as normal images', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('imgAtts')
    expect(bubble).toContain('Open image')
  })
})

describe('live location display', () => {
  it('root cause: prettyPreview strips the marker, raw content keeps it', () => {
    const raw = '📍 Live location\n[live:42]'
    expect(parseLiveSessionId(prettyPreview(raw))).toBeNull()
    expect(parseLiveSessionId(raw)).toBe(42)
  })
  it('bubble parses the session id from raw msg.content', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('parseLiveSessionId(msg.content)')
    expect(bubble).not.toContain('parseLiveSessionId(content)')
  })
  it('status labels are honest', () => {
    expect(liveSessionStatus({ active: true })).toBe('live')
    expect(liveSessionStatus({ active: false, stopped_at: '2026-01-01' })).toBe('ended')
    expect(liveSessionStatus({ active: false, expires_at: '2000-01-01T00:00:00Z' })).toBe('expired')
    expect(liveSessionStatus(null)).toBe('unavailable')
  })
  it('card has retry, click-through map, stop/resume', () => {
    const card = src('LiveLocationCard.tsx')
    expect(card).toContain('Retry')
    expect(card).toContain('pointer-events-none')
    expect(card).toContain('Stop sharing')
    expect(card).toContain('Resume live updates')
    expect(card).toContain('Open map')
  })
})

describe('image/video view', () => {
  it('single image is contain (no crop), collage is square, error retry exists', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('object-contain mx-auto')
    expect(bubble).toContain('aspect-square')
    expect(bubble).toContain("Image didn't load — tap to retry")
    expect(bubble).toContain('max-h-[min(420px,60dvh)]')
  })
  it('video opens fullscreen viewer and keeps native controls inline', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('Open video full screen')
    expect(bubble).toContain('playsInline')
  })
  it('viewer: caption/sender, share, loading/error/retry, view-once no download', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('cur.caption')
    expect(box).toContain('cur.sender')
    expect(box).toContain('navigator.share')
    expect(box).toContain("Couldn't load this")
    expect(box).toContain('noDownload')
    expect(box).toContain('safe-area-inset-top')
    expect(box).toContain('safe-area-inset-bottom')
  })
  it('data-saver tap-to-load untouched', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('mediaGated')
    expect(bubble).toContain('tap to load')
  })
})
