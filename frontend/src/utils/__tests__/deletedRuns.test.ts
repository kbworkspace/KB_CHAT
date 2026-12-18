import { describe, expect, it } from 'vitest'
import { collapseDeletedRuns } from '../deletedRuns'

const msg = (id: number, deleted: boolean, day = '2026-12-18T10:00:00') => ({
  kind: 'msg',
  key: `m-${id}`,
  created_at: day,
  msg: { id, is_deleted: deleted },
})

describe('collapseDeletedRuns', () => {
  it('collapses a run of deleted messages into one placeholder', () => {
    const out = collapseDeletedRuns([msg(1, false), msg(2, true), msg(3, true), msg(4, true), msg(5, false)])
    expect(out.map((i) => i.kind)).toEqual(['msg', 'deleted', 'msg'])
    expect(out[1].deletedCount).toBe(3)
    expect(out[1].msg.id).toBe(2)
  })

  it('keeps a single deleted message as a normal bubble', () => {
    const out = collapseDeletedRuns([msg(1, true), msg(2, false)])
    expect(out.map((i) => i.kind)).toEqual(['msg', 'msg'])
  })

  it('does not collapse across a calendar-day change', () => {
    const out = collapseDeletedRuns([
      msg(1, true, '2026-12-17T23:59:00'),
      msg(2, true, '2026-12-18T00:01:00'),
    ])
    expect(out).toHaveLength(2)
    expect(out.every((i) => i.kind === 'msg')).toBe(true)
  })

  it('polls and events break a run', () => {
    const poll = { kind: 'poll', key: 'p-1', created_at: '2026-12-18T10:00:00', poll: { id: 1 } }
    const out = collapseDeletedRuns([msg(1, true), msg(2, true), poll as any, msg(3, true), msg(4, true)])
    expect(out.map((i) => i.kind)).toEqual(['deleted', 'poll', 'deleted'])
    expect(out[0].deletedCount).toBe(2)
    expect(out[2].deletedCount).toBe(2)
  })

  it('handles empty input', () => {
    expect(collapseDeletedRuns([])).toEqual([])
  })
})
