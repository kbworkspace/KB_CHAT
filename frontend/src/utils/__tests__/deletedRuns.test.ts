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

  it('polls interleaved by timestamp do not break a run', () => {
    const poll = { kind: 'poll', key: 'p-1', created_at: '2026-12-18T10:00:00', poll: { id: 1 } }
    const out = collapseDeletedRuns([msg(1, true), poll as any, msg(2, true), msg(3, true)])
    expect(out.map((i) => i.kind)).toEqual(['deleted', 'poll'])
    expect(out[0].deletedCount).toBe(3)
  })

  it('collapses across different senders', () => {
    const a = { ...msg(1, true), msg: { id: 1, is_deleted: true, sender_id: 7 } }
    const b = { ...msg(2, true), msg: { id: 2, is_deleted: true, sender_id: 9 } }
    const c = { ...msg(3, true), msg: { id: 3, is_deleted: true, sender_id: 7 } }
    const out = collapseDeletedRuns([a, b, c] as any)
    expect(out).toHaveLength(1)
    expect(out[0].deletedCount).toBe(3)
  })

  it('recognises legacy deleted rows by placeholder content only', () => {
    const legacy = (id: number) => ({
      kind: 'msg', key: `m-${id}`, created_at: '2026-12-18T10:00:00',
      msg: { id, is_deleted: false, content: 'Message deleted', sender_id: id },
    })
    const out = collapseDeletedRuns([legacy(1), legacy(2), legacy(3)] as any)
    expect(out).toHaveLength(1)
    expect(out[0].kind).toBe('deleted')
    expect(out[0].deletedCount).toBe(3)
  })

  it('system rows between deleted messages do not break a run', () => {
    const sys = { kind: 'msg', key: 's-1', created_at: '2026-12-18T10:00:00', msg: { id: 99, message_type: 'system', content: 'joined' } }
    const out = collapseDeletedRuns([msg(1, true), sys as any, msg(2, true)])
    expect(out.map((i) => i.kind)).toEqual(['deleted', 'msg'])
    expect(out[0].deletedCount).toBe(2)
  })

  it('handles empty input', () => {
    expect(collapseDeletedRuns([])).toEqual([])
  })
})
