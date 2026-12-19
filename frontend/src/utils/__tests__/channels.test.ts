import { describe, expect, it } from 'vitest'
import {
  channelRole,
  extractChannelMedia,
  groupChannels,
  normalizeChannel,
  normalizeChannels,
  postHasMedia,
  postText,
  validateChannelForm,
  validatePollForm,
} from '../channels'

const row = (id: number, over: any = {}) => ({
  id,
  name: `Channel ${id}`,
  description: null,
  owner_id: 9,
  is_owner: false,
  followed: false,
  follower_count: 0,
  post_count: 0,
  created_at: null,
  ...over,
})

describe('normalizeChannels', () => {
  it('dedupes, drops unusable rows, and cleans legacy shapes', () => {
    const out = normalizeChannels([
      row(1, { name: '  News  ', follower_count: '12', post_count: -3, category: 'TECH' }),
      row(1, { name: 'Duplicate' }),
      { name: 'No id' },
      null,
      row(2, { name: '', category: 'keyword-guess', is_owner: 'yes', followed: 1 }),
    ])
    expect(out.map((c) => c.id)).toEqual([1, 2])
    expect(out[0]).toMatchObject({ name: 'News', follower_count: 12, post_count: 0, category: 'tech' })
    expect(out[1]).toMatchObject({ name: 'Untitled channel', category: null, is_owner: false, followed: false })
  })

  it('returns null for a row without a numeric id', () => {
    expect(normalizeChannel({ name: 'x' })).toBeNull()
    expect(normalizeChannels('nope')).toEqual([])
  })
})

describe('groupChannels', () => {
  const channels = normalizeChannels([
    row(1, { name: 'Mine', is_owner: true, followed: true, follower_count: 50 }),
    row(2, { name: 'Followed', followed: true, follower_count: 40, category: 'music' }),
    row(3, { name: 'Popular', follower_count: 30, post_count: 2, category: 'tech', description: 'Coding daily' }),
    row(4, { name: 'Quiet', follower_count: 0 }),
    row(5, { name: 'Also popular', follower_count: 30, post_count: 9 }),
  ])

  it('never double-counts owned channels as following', () => {
    const g = groupChannels(channels, '', null, false)
    expect(g.yours.map((c) => c.id)).toEqual([1])
    expect(g.following.map((c) => c.id)).toEqual([2])
    expect(g.discover.map((c) => c.id)).toEqual([3, 4, 5])
    expect(g.counts).toEqual({ discover: 3, following: 1, yours: 1 })
  })

  it('most followed is a plain follower sort over discover only', () => {
    const g = groupChannels(channels, '', null, false)
    expect(g.mostFollowed.map((c) => c.id)).toEqual([5, 3])
  })

  it('search matches name, description, and stored category label', () => {
    expect(groupChannels(channels, 'coding', null, false).discover.map((c) => c.id)).toEqual([3])
    expect(groupChannels(channels, 'technology', null, false).discover.map((c) => c.id)).toEqual([3])
    expect(groupChannels(channels, 'music', null, false).following.map((c) => c.id)).toEqual([2])
  })

  it('category filter uses stored category only, sort A–Z works', () => {
    expect(groupChannels(channels, '', 'tech', false).discover.map((c) => c.id)).toEqual([3])
    expect(groupChannels(channels, '', null, true).discover.map((c) => c.name)).toEqual([
      'Also popular',
      'Popular',
      'Quiet',
    ])
  })

  it('tab counts stay real totals while searching; results counted separately', () => {
    const g = groupChannels(channels, 'coding', null, false)
    expect(g.counts).toEqual({ discover: 3, following: 1, yours: 1 })
    expect(g.visibleCounts).toEqual({ discover: 1, following: 0, yours: 0 })
    expect(g.resultCount).toBe(1)
    const none = groupChannels(channels, 'zzz-no-match', null, false)
    expect(none.counts).toEqual({ discover: 3, following: 1, yours: 1 })
    expect(none.resultCount).toBe(0)
    const cat = groupChannels(channels, '', 'music', false)
    expect(cat.counts).toEqual({ discover: 3, following: 1, yours: 1 })
    expect(cat.resultCount).toBe(1)
  })

  it('roles are owner, following, or discover', () => {
    expect(channels.map(channelRole)).toEqual(['owner', 'following', 'discover', 'discover', 'discover'])
  })
})

describe('validation and post text', () => {
  it('channel form requires a name within backend limits', () => {
    expect(validateChannelForm('  ', '')).toMatch(/Add a name/)
    expect(validateChannelForm('x'.repeat(101), '')).toMatch(/100/)
    expect(validateChannelForm('News', 'x'.repeat(501))).toMatch(/500/)
    expect(validateChannelForm('News', 'Daily')).toBeNull()
  })

  it('poll form requires a question and two options', () => {
    expect(validatePollForm('', ['a', 'b'])).toMatch(/question/)
    expect(validatePollForm('Q?', ['a', ' '])).toMatch(/two/)
    expect(validatePollForm('Q?', ['a', 'b'])).toBeNull()
  })

  it('media URLs are separated from post text', () => {
    const content = 'Hello\nhttps://cdn.example.com/image/upload/pic.jpg'
    expect(postHasMedia(content)).toBe(true)
    expect(postText(content)).toBe('Hello')
    expect(postText('https://cdn.example.com/video/upload/clip.mp4')).toBe('')
    expect(postText('Plain update')).toBe('Plain update')
  })
})

describe('extractChannelMedia', () => {
  it('returns post media newest first, excluding channel photo/cover', () => {
    const avatar = 'https://cdn.example.com/image/upload/avatar.jpg'
    const cover = 'https://cdn.example.com/image/upload/cover.jpg'
    const items = extractChannelMedia(
      [
        { id: 1, created_at: '2026-12-18T10:00:00Z', content: `Old https://cdn.example.com/image/upload/a.jpg ${avatar}` },
        { id: 2, created_at: '2026-12-19T10:00:00Z', content: 'New https://cdn.example.com/video/upload/b.mp4 https://cdn.example.com/image/upload/c.png' },
        { id: 3, created_at: '2026-12-19T11:00:00Z', content: `Cover again ${cover}` },
        { id: 4, created_at: null, content: 'text only' },
      ],
      [avatar, cover],
    )
    expect(items.map((i) => [i.postId, i.kind])).toEqual([
      [2, 'image'],
      [2, 'video'],
      [1, 'image'],
    ])
    expect(items.some((i) => i.url === avatar || i.url === cover)).toBe(false)
  })

  it('handles empty/legacy post shapes', () => {
    expect(extractChannelMedia([])).toEqual([])
    expect(extractChannelMedia(null as any)).toEqual([])
    expect(extractChannelMedia([{ id: 1, content: null }])).toEqual([])
  })
})
