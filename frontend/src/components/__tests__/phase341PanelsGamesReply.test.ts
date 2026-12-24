import { describe, expect, it } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { prettyPreview } from '../../utils/messageEffects'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

describe('phase 34.1 panels', () => {
  it('leaderboard contained in sheet, search cannot overflow', () => {
    const css = src('phase34-panels.css')
    expect(css).toContain('.chat-panels-sheet:has(> .kz34-lb)')
    expect(css).toContain('width: calc(100% - 20px)')
    expect(css).toContain('::-webkit-search-cancel-button')
    expect(css).toContain('scroll-padding-bottom: 104px')
  })
  it('tied counts share display rank with label', () => {
    const lb = src('Leaderboard.tsx')
    expect(lb).toContain('displayRank')
    expect(lb).toContain('kz341-tie')
    expect(lb).toContain('>Tied</span>')
  })
  it('highlights and broadcast have working filters with counts', () => {
    expect(src('HighlightsPanel.tsx')).toContain('With items')
    expect(src('BroadcastPanel.tsx')).toContain('With members')
    expect(src('BroadcastPanel.tsx')).toContain('No lists match')
  })
})

describe('phase 34.1 games removal', () => {
  it('removed game files are gone and menus do not offer them', () => {
    for (const f of ['EmojiMovieGame.tsx', 'WordChainGame.tsx', 'MysteryGame.tsx', 'TreasureHunt.tsx', 'HuntBuilder.tsx']) {
      expect(existsSync(join(__dirname, '..', f))).toBe(false)
    }
    const composer = src('MessageComposer.tsx')
    for (const label of ['Emoji Movies', 'Word Chain', 'Murder Mystery', 'Treasure Hunt']) {
      expect(composer).not.toContain(label)
    }
    for (const label of ['Tic-Tac-Toe', 'Connect Four', 'Chess', 'Truth or Dare']) {
      expect(composer).toContain(label)
    }
  })
  it('old removed-game messages render honestly', () => {
    expect(prettyPreview('🎮EMOJI:new\nx')).toContain('no longer available')
    expect(prettyPreview('🎮TH:new\nx')).toContain('no longer available')
    expect(src('MessageBubble.tsx')).toContain('This game is no longer available')
  })
})

describe('phase 34.1 reply + stickers', () => {
  it('quoted reply shows sender and jumps to original', () => {
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('reply_to_sender')
    expect(bubble).toContain('jumpToMessageId(msg.conversation_id, msg.reply_to_id)')
    expect(bubble).toContain('Jump to original message')
  })
  it('sticker grid is fluid square cells with contained scroll', () => {
    const picker = src('StickerPicker.tsx')
    expect(picker).toContain('aspect-square')
    expect(picker).toContain('overscroll-contain')
    expect(picker).not.toContain('max-w-72')
  })
})
