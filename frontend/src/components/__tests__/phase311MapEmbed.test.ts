/** Phase 31.1: OSM map embed renders (CSP origin) + graceful fallback. */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { osmEmbedUrl } from '../../utils/liveLocation'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('osmEmbedUrl', () => {
  it('builds the exact embed origin the CSP allowlists', () => {
    const url = new URL(osmEmbedUrl(13.0827, 80.2707))
    expect(url.origin).toBe('https://www.openstreetmap.org')
    expect(url.pathname).toBe('/export/embed.html')
    expect(url.searchParams.get('layer')).toBe('mapnik')
    expect(url.searchParams.get('marker')).toBe('13.0827,80.2707')
    const bbox = (url.searchParams.get('bbox') || '').split(',').map(Number)
    expect(bbox).toHaveLength(4)
    expect(bbox[0]).toBeLessThan(80.2707)
    expect(bbox[2]).toBeGreaterThan(80.2707)
    expect(bbox[1]).toBeLessThan(13.0827)
    expect(bbox[3]).toBeGreaterThan(13.0827)
  })
})

describe('MapEmbed fallback', () => {
  it('shows coordinates + prominent Open map + Retry when the iframe fails', () => {
    const embed = src('MapEmbed.tsx')
    expect(embed).toContain('Map preview unavailable')
    expect(embed).toContain('Open map')
    expect(embed).toContain('Retry map')
    expect(embed).toContain('onError')
    expect(embed).toContain('10000')
    expect(embed).toContain('IntersectionObserver')
    expect(embed).toContain('osmEmbedUrl(lat, lon)')
    expect(embed).toContain('pointer-events-none')
  })

  it('both live and static location cards use the shared embed', () => {
    expect(src('LiveLocationCard.tsx')).toContain('<MapEmbed')
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('<MapEmbed')
    // No second hand-rolled OSM iframe that could drift from the CSP origin.
    expect(bubble).not.toContain('export/embed.html')
    expect(src('LiveLocationCard.tsx')).not.toContain('export/embed.html')
  })
})
