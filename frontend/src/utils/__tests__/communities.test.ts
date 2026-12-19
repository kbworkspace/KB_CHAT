import { describe, expect, it } from 'vitest'
import {
  communityStats,
  groupCommunities,
  normalizeCommunities,
  peopleLabel,
  validateCommunityForm,
} from '../communities'

const conv = (id: number, members: any[], last?: string) => ({
  id,
  is_group: true,
  members,
  last_message: last ? { id: id * 10, content: 'hi', created_at: last } : null,
})

describe('community normalization', () => {
  it('tolerates legacy and partial rows, dedupes communities and groups', () => {
    const rows = normalizeCommunities([
      { id: 1, name: '  Alpha ', description: '  ', owner_id: '7', groups: [
        { id: 9, title: '', member_count: '3' },
        { id: 9, title: 'Dupe', member_count: 99 },
        { id: 'x', title: 'Bad' },
      ] },
      { id: 1, name: 'Dupe community', groups: [] },
      { id: 'nope', name: 'Bad' },
      { id: 2, groups: 'nope' },
      null,
    ])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ name: 'Alpha', description: null, owner_id: 7 })
    expect(rows[0].groups).toEqual([{ id: 9, title: 'Group', avatar_url: null, member_count: 3 }])
    expect(rows[1].name).toBe('Untitled community')
    expect(rows[1].groups).toEqual([])
  })
})

describe('honest people counts', () => {
  const community = normalizeCommunities([{
    id: 1, name: 'Alpha', owner_id: 7,
    groups: [
      { id: 9, title: 'One', member_count: 2 },
      { id: 10, title: 'Two', member_count: 2 },
    ],
  }])[0]

  it('counts unique members only when every roster is complete', () => {
    const byId = new Map([
      [9, conv(9, [{ user_id: 1, is_online: true }, { user_id: 2 }])],
      [10, conv(10, [{ user_id: 2 }, { user_id: 3, is_online: true }])],
    ])
    const stats = communityStats(community, byId)
    expect(stats.memberships).toBe(4)
    expect(stats.memberTotal).toBe(3)
    expect(stats.knownOnline).toBe(2)
    expect(peopleLabel(stats)).toBe('3 members')
  })

  it('labels summed counts as memberships when rosters are incomplete', () => {
    const stats = communityStats(community, new Map([[9, conv(9, [{ user_id: 1 }])]]))
    expect(stats.rosterComplete).toBe(false)
    expect(stats.memberTotal).toBeNull()
    expect(peopleLabel(stats)).toBe('4 group memberships')
  })
})

describe('grouping, search and filter', () => {
  const list = normalizeCommunities([
    { id: 1, name: 'Alpha', description: 'Study circle', owner_id: 7, groups: [{ id: 9, title: 'Physics', member_count: 2 }] },
    { id: 2, name: 'Beta', description: 'Neighbours', owner_id: 8, groups: [{ id: 10, title: 'Block A', member_count: 5 }] },
    { id: 3, name: 'Gamma', owner_id: 7, groups: [] },
  ])
  const byId = new Map([
    [9, conv(9, [], '2026-12-19T10:00:00Z')],
    [10, conv(10, [], '2026-12-19T12:00:00Z')],
  ])

  it('separates owned from joined without a discover claim', () => {
    const s = groupCommunities(list, 7, '', 'all', byId)
    expect(s.owned.map((c) => c.name)).toEqual(['Alpha', 'Gamma'])
    expect(s.joined.map((c) => c.name)).toEqual(['Beta'])
    expect(groupCommunities(list, 7, '', 'joined', byId).owned).toEqual([])
  })

  it('searches name, description and linked group titles', () => {
    expect(groupCommunities(list, 7, 'physics', 'all', byId).owned.map((c) => c.name)).toEqual(['Alpha'])
    expect(groupCommunities(list, 7, 'neighbours', 'all', byId).joined.map((c) => c.name)).toEqual(['Beta'])
    expect(groupCommunities(list, 7, 'missing', 'all', byId).total).toBe(0)
  })
})

describe('form validation', () => {
  it('requires a name and enforces backend limits', () => {
    expect(validateCommunityForm('  ', '')).toContain('name')
    expect(validateCommunityForm('x'.repeat(101), '')).toContain('100')
    expect(validateCommunityForm('Alpha', 'x'.repeat(501))).toContain('500')
    expect(validateCommunityForm('Alpha', 'About')).toBeNull()
  })
})
