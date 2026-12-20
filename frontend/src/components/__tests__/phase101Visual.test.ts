// Phase 10.1: desktop nav + Channels live re-check fixes.
// Rail label fit, media grid aspects, stable tab counts, honest mute
// wording, and a filled desktop panel surface.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const css = read('src/index.css')
const channels = read('src/components/ChannelsPanel.tsx')
const communities = read('src/components/CommunitiesPanel.tsx')
const desktopBlock = css.slice(css.indexOf('Phase 9.2'), css.indexOf('Phase 10 — Channels'))
const phase101 = css.slice(css.indexOf('Phase 10.1'))

describe('Phase 10.1 rail label fit', () => {
  it('rail is wide enough for the full Communities label, no ellipsis', () => {
    expect(desktopBlock).toContain('flex: 0 0 108px; width: 108px;')
    expect(desktopBlock).toContain('font-size: 11.5px;')
    expect(desktopBlock).toContain('.desktop-nav-label { max-width: 100%; white-space: nowrap; }')
    expect(desktopBlock).not.toMatch(/\.desktop-nav-label \{[^}]*ellipsis/)
    expect(desktopBlock).not.toMatch(/\.desktop-nav-label \{[^}]*overflow: hidden/)
  })
})

describe('Phase 10.1 desktop panel surface', () => {
  it('panel column is capped and centered inside a filled surface', () => {
    expect(desktopBlock).toContain('background: var(--bg-secondary, #111118);')
    expect(desktopBlock).toContain('border-left: 1px solid var(--hairline')
    expect(desktopBlock).toContain('width: 100%; max-width: 980px;')
    expect(desktopBlock).toContain('margin-inline: auto;')
    expect(desktopBlock).toContain('border-inline: 1px solid var(--hairline')
    // Chat list is not squeezed; mobile sheet rules stay below 1024px.
    expect(desktopBlock).toContain('.chat-shell > .conv-panel { flex: 0 0 360px; width: 360px; min-width: 0; }')
    expect(css).toContain('@media (max-width: 1023.5px) {\n  .chat-panels-sheet {')
  })
})

describe('Phase 10.1 channels media grid', () => {
  it('identity images are labelled separately from post media', () => {
    expect(channels).toContain('Channel images')
    expect(channels).toContain('Channel photo')
    expect(channels).toContain('Channel cover')
    expect(channels).toContain('Post media')
    expect(channels).toContain('extractChannelMedia(posts, [c.avatar_url, c.cover_url])')
    expect(channels).toContain('No post media yet.')
    expect(channels).toContain('aria-label={`Open ${item.kind} from ${c.name}')
    expect(channels).toContain('aria-label={`Open channel photo for ${c.name}`}')
    expect(channels).toContain('aria-label={`Open channel cover for ${c.name}`}')
  })

  it('tiles keep aspect and never distort', () => {
    expect(phase101).toContain('.channels-media-tile {')
    expect(phase101).toContain('aspect-ratio: 1 / 1;')
    expect(phase101).toContain('.channels-media-tile img, .channels-media-tile video { display: block; width: 100%; height: 100%; object-fit: cover; }')
    expect(phase101).toContain('.channels-media-tile-photo img { object-fit: contain;')
    expect(phase101).toContain('.channels-media-tile-cover { aspect-ratio: 16 / 9; }')
    expect(phase101).toContain('grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));')
  })
})

describe('Phase 10.1 stable tab counts', () => {
  it('channels tabs use totals and search results are shown separately', () => {
    expect(channels).toContain('{t.label} <span>{groups.counts[t.id]}</span>')
    expect(channels).toContain('channels-result-count')
    expect(channels).toContain('groups.resultCount')
    expect(channels).toContain('tab counts show totals')
  })

  it('communities already uses totals with a separate result count', () => {
    expect(communities).toContain("['all', 'All', lists.length]")
    expect(communities).toContain("['owned', 'Owned by you', ownedCount]")
    expect(communities).toContain('communities-result-count')
  })
})

describe('Phase 10.1 honest mute wording', () => {
  it('every channel mute label/notice is local-only', () => {
    expect(channels).not.toContain('Mute notifications')
    expect(channels).not.toContain('Unmute notifications')
    expect(channels).toContain("'Unmute on this device' : 'Mute on this device'")
    expect(channels).toContain("'Muted on this device' : 'Mute on this device'")
    expect(channels).toContain("'Unmute channel on this device' : 'Mute channel on this device'")
    expect(channels).toContain('Muted on this device only. Server notifications are not changed.')
    expect(channels).toContain('Unmuted on this device.')
    expect(channels).toContain('server notifications are not changed')
    expect(channels).toContain("bits.push('Muted on this device')")
  })
})

describe('Phase 10.2 single search focus ring', () => {
  it('wrapper draws the ring; inner search inputs draw no second outline', () => {
    expect(css).toContain('.channels-search:focus-within { outline: 2px solid')
    expect(css).toContain('.communities-search:focus-within { outline: 2px solid')
    expect(css).toContain('.calls-search:focus-within { outline: 2px solid')
    const phase102 = css.slice(css.indexOf('Phase 10.2'))
    expect(phase102).toContain('.channels-search input:focus-visible,')
    expect(phase102).toContain('.communities-search input:focus-visible,')
    expect(phase102).toContain('.calls-search input:focus-visible { outline: none !important; }')
  })
})
