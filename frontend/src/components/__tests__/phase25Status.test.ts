/**
 * Phase 25 Status contracts: real reactions (not emoji chat messages),
 * quoted reply, Close Friends, archive/repost, link/mention stickers,
 * font styles, tap zones, owner-only reaction totals.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  privacyLabel, reactionSummary, linkHost, statusFontClass, STATUS_FONTS,
} from '../../utils/status'

const read = (path: string) => readFileSync(path, 'utf8')
const panel = read('src/components/StatusPanel.tsx')
const viewer = read('src/components/StatusViewer.tsx')
const api = read('src/services/api.ts')
const css = read('src/index.css')

describe('Phase 25 status utils', () => {
  it('privacy, reaction summary, link host and fonts are honest', () => {
    expect(privacyLabel('close_friends')).toBe('Close Friends')
    expect(reactionSummary({ '❤️': 3, '🔥': 1 })).toBe('❤️ 3 · 🔥 1')
    expect(reactionSummary({})).toBe('')
    expect(reactionSummary(null)).toBe('')
    expect(linkHost('https://www.example.com/x?y=1')).toBe('example.com')
    expect(statusFontClass('serif')).toBe('status-font-serif')
    expect(statusFontClass('nope')).toBe('status-font-classic')
    expect(STATUS_FONTS.map((f) => f.id)).toEqual(['classic', 'bold', 'serif', 'mono'])
  })
})

describe('Phase 25 status viewer', () => {
  it('reactions and reply go through the real status endpoints', () => {
    // Phase 48: id captured at send time so completion cannot land on
    // a different status; same real endpoints.
    expect(viewer).toContain('statusApi.react(statusId, emoji)')
    expect(viewer).toContain('statusApi.reply(statusId, t)')
    expect(viewer).not.toContain('convApi.create')
    expect(viewer).toContain('aria-pressed={myReaction === emoji}')
    expect(viewer).toContain('Reaction removed')
  })

  it('link sticker, mentions, font and own reaction totals render', () => {
    expect(viewer).toContain('status-link-sticker25')
    expect(viewer).toContain('rel="noopener noreferrer"')
    expect(viewer).toContain('status-mention-chip25')
    expect(viewer).toContain('statusFontClass(cur.font_style)')
    expect(viewer).toContain('reactionSummary(cur.reaction_counts)')
  })

  it('tap zones: left previous, right next, centre pause', () => {
    expect(viewer).toContain('x < 0.3')
    expect(viewer).toContain('x > 0.7')
    expect(viewer).toContain('Tap left or right for previous or next')
  })
})

describe('Phase 25 status panel + composer', () => {
  it('Close Friends audience with saved-list editor', () => {
    expect(panel).toContain("label: 'Close Friends'")
    expect(panel).toContain('statusApi.saveCloseFriends(cfDraft)')
    expect(panel).toContain('Edit Close Friends list')
    expect(panel).toContain('Add people to Close Friends first')
  })

  it('link sticker, mentions and font styles in composer', () => {
    expect(panel).toContain('Link sticker (optional)')
    expect(panel).toContain('Mention people')
    expect(panel).toContain('STATUS_FONTS')
    expect(panel).toContain("fd.append('mentioned_ids'")
    expect(panel).toContain("fd.append('link_url'")
    expect(panel).toContain("fd.append('font_style', fontStyle)")
  })

  it('archive with repost/download and reaction details on own statuses', () => {
    expect(panel).toContain('statusApi.archive()')
    expect(panel).toContain('statusApi.repost(id)')
    expect(panel).toContain('Archive · {archive.length}')
    expect(panel).toContain('Only you can see these')
    expect(panel).toContain('status-reactions-summary25')
    expect(panel).toContain('Download this status')
  })

  it('api + css contracts exist with 44px targets', () => {
    expect(api).toContain('/api/status/close-friends')
    expect(api).toContain('/api/status/archive')
    expect(css).toContain('.status-link-sticker25')
    expect(css).toContain('.status-font-serif')
    expect(css).toContain('Phase 25 Status')
    expect(css).toMatch(/\.status-mention-btn25 \{[^}]*min-height: 44px/)
    expect(css).toMatch(/\.status-repost-btn25 \{[^}]*min-height: 44px/)
  })
})
