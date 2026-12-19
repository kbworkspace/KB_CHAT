import { describe, expect, it } from 'vitest'
import {
  groupStatuses, firstUnseenIndex, resolveStatusBackground, statusTextClass,
  privacyLabel, timeLeftLabel, statusTimeLabel, statusTitle, STATUS_BACKGROUNDS,
} from '../status'

const row = (id: number, user_id: number, created_at: string, extra: any = {}) => ({
  id, user_id, created_at, display_name: `User ${user_id}`, media_type: 'text', content: `s${id}`, ...extra,
})

describe('Phase 7 status grouping', () => {
  it('groups by person; any unseen update puts the person in New', () => {
    const recent = [row(3, 1, '2026-12-19T12:00:00Z'), row(5, 2, '2026-12-19T11:00:00Z')]
    const viewed = [
      row(2, 1, '2026-12-19T10:00:00Z', { viewed: true }),
      row(4, 3, '2026-12-19T09:00:00Z', { viewed: true }),
    ]
    const { fresh, seen } = groupStatuses(recent, viewed)
    expect(fresh.map((g) => g.userId)).toEqual([1, 2])
    expect(seen.map((g) => g.userId)).toEqual([3])
    const g1 = fresh[0]
    expect(g1.statuses.map((s) => s.id)).toEqual([3, 2]) // newest first in list
    expect(g1.playable.map((s) => s.id)).toEqual([2, 3]) // oldest first in viewer
    expect(g1.unseenCount).toBe(1)
    expect(firstUnseenIndex(g1)).toBe(1) // opens at first unseen
  })

  it('handles empty feeds and missing names', () => {
    expect(groupStatuses([], [])).toEqual({ fresh: [], seen: [] })
    const { fresh } = groupStatuses([{ id: 1, user_id: 9, created_at: null }], [])
    expect(fresh[0].displayName).toBe('Someone')
    expect(firstUnseenIndex(fresh[0])).toBe(0)
  })
})

describe('Phase 7 status backgrounds', () => {
  it('every offered background is a named calm class', () => {
    expect(STATUS_BACKGROUNDS.length).toBeGreaterThanOrEqual(6)
    for (const b of STATUS_BACKGROUNDS) {
      expect(b.label.length).toBeGreaterThan(2)
      expect(resolveStatusBackground(b.className)).toBe(b.className)
    }
  })

  it('legacy saturated gradient classes map to calm colours', () => {
    expect(resolveStatusBackground('bg-gradient-to-br from-violet-600 to-indigo-600')).toBe('status-bg-violet')
    expect(resolveStatusBackground('bg-gradient-to-br from-rose-500 to-orange-500')).toBe('status-bg-ember')
    expect(resolveStatusBackground('bg-slate-900')).toBe('status-bg-slate')
    expect(resolveStatusBackground(null)).toBe('status-bg-midnight')
    expect(resolveStatusBackground('anything-unknown')).toBe('status-bg-midnight')
  })

  it('text size shrinks as the thought grows', () => {
    expect(statusTextClass('hi')).toBe('status-text-xl')
    expect(statusTextClass('x'.repeat(60))).toBe('status-text-lg')
    expect(statusTextClass('x'.repeat(120))).toBe('status-text-md')
    expect(statusTextClass('x'.repeat(190))).toBe('status-text-sm')
  })
})

describe('Phase 7 status labels', () => {
  const now = new Date('2026-12-19T18:00:00Z').getTime()

  it('privacy labels are plain words, never raw enum values', () => {
    expect(privacyLabel('contacts')).toBe('My contacts')
    expect(privacyLabel('nobody')).toBe('Only you')
    expect(privacyLabel('selected')).toBe('Selected people')
    expect(privacyLabel('selected', 1)).toBe('1 selected person')
    expect(privacyLabel('selected', 4)).toBe('4 selected people')
    expect(privacyLabel(undefined)).toBe('My contacts')
  })

  it('time-left counts down the 24h life', () => {
    expect(timeLeftLabel('2026-12-20T12:00:00Z', now)).toBe('18h left')
    expect(timeLeftLabel('2026-12-19T20:30:00Z', now)).toBe('2h 30m left')
    expect(timeLeftLabel('2026-12-19T18:45:00Z', now)).toBe('45m left')
    expect(timeLeftLabel('2026-12-19T17:00:00Z', now)).toBe('Expired')
    expect(timeLeftLabel(null, now)).toBe('')
  })

  it('relative time is compact and honest', () => {
    expect(statusTimeLabel('2026-12-19T17:59:30Z', now)).toBe('Just now')
    expect(statusTimeLabel('2026-12-19T17:30:00Z', now)).toBe('30m ago')
    expect(statusTimeLabel('2026-12-19T15:00:00Z', now)).toBe('3h ago')
    expect(statusTimeLabel(null, now)).toBe('')
  })

  it('titles fall back by media type', () => {
    expect(statusTitle({ id: 1, caption: ' Beach ' })).toBe('Beach')
    expect(statusTitle({ id: 1, media_type: 'image' })).toBe('Photo')
    expect(statusTitle({ id: 1, media_type: 'audio' })).toBe('Voice note')
    expect(statusTitle({ id: 1 })).toBe('Status')
  })
})
