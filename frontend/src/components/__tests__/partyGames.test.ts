// Truth-or-Dare: decks, referee, protocol, replay rules.
import { describe, expect, it } from 'vitest'

import {
  DARES,
  TRUTHS,
  collectTod,
  parseTodDone,
  parseTodSpin,
  todCardText,
  todScores,
  isTodChallenge,
} from '../../utils/truthOrDare'

const msg = (id: number, sender_id: number | null, content: string, name?: string) => ({
  id,
  sender_id,
  sender_display_name: name ?? `u${sender_id}`,
  content,
})

describe('truth-or-dare protocol', () => {
  it('recognizes challenges, spins and dones', () => {
    expect(isTodChallenge('🎮TOD:new\nplay!')).toBe(true)
    expect(isTodChallenge('🎮TTT:new')).toBe(false)
    expect(parseTodSpin('🎮TOD:spin:5:truth:3', 5)).toMatchObject({ kind: 'truth', index: 3 })
    expect(parseTodSpin('🎮TOD:spin:5:dare:99', 5)?.index).toBeLessThan(DARES.length)
    expect(parseTodSpin('🎮TOD:spin:6:truth:3', 5)).toBeNull()
    expect(parseTodDone('🎮TOD:done:5', 5)).toBe(true)
    expect(parseTodDone('🎮TOD:done:6', 5)).toBe(false)
  })

  it('resolves identical cards on both sides from the index', () => {
    const a = todCardText({ kind: 'dare', index: 2, senderId: 1, senderName: 'x' })
    const b = todCardText({ kind: 'dare', index: 2 + DARES.length, senderId: 9, senderName: 'y' })
    expect(a).toBe(b)
    expect(a.length).toBeGreaterThan(10)
  })

  it('replays spins and scores completions', () => {
    const msgs = [
      msg(1, 7, '🎮TOD:new'),
      msg(2, 7, '🎮TOD:spin:9:truth:0'),
      msg(3, 8, '🎮TOD:spin:9:dare:1'),
      msg(4, 8, '🎮TOD:done:9'),
      msg(5, 8, '🎮TOD:done:9'),
      msg(6, 9, '🎮TOD:spin:4:truth:0'), // other challenge: ignored
      { ...msg(7, 7, '🎮TOD:spin:9:truth:2'), is_deleted: true },
    ]
    const { spins, dones } = collectTod(9, msgs)
    expect(spins.length).toBe(2)
    expect(dones.length).toBe(2)
    expect(todScores({ spins, dones })).toEqual([{ name: 'u8', count: 2 }])
  })

  it('decks are non-empty and well-formed', () => {
    expect(TRUTHS.length).toBeGreaterThanOrEqual(10)
    expect(DARES.length).toBeGreaterThanOrEqual(10)
    for (const q of [...TRUTHS, ...DARES]) expect(q.trim().length).toBeGreaterThan(10)
  })
})
