import { describe, expect, it } from 'vitest'
import {
  callDayLabel, callOutcome, callPhaseLabel, formatCallDuration, formatElapsed,
  groupCallsByDay, groupGridClass, normalizeCall, normalizeCalls, recentCallPeople,
} from '../calls'

describe('call history normalization', () => {
  it('labels missed incoming, no-answer outgoing and declined honestly', () => {
    const missed = normalizeCall({
      id: 1, caller_id: 2, callee_id: 1, caller_display: 'Asha', call_type: 'video',
      status: 'missed', started_at: '2026-12-19T10:00:00Z', duration_seconds: 0, conversation_id: 9,
    }, 1)
    expect(missed).toMatchObject({ peerId: 2, peerName: 'Asha', direction: 'incoming', outcome: 'missed', missed: true })
    expect(missed.detail).toBe('Missed · video call')

    const noAnswer = normalizeCall({
      id: 2, caller_id: 1, callee_id: 3, callee_display: 'Ravi', call_type: 'voice',
      status: 'missed', started_at: '2026-12-19T11:00:00Z', duration_seconds: 45,
    }, 1)
    expect(noAnswer.outcome).toBe('no-answer')
    expect(noAnswer.missed).toBe(false)
    expect(noAnswer.detail).toBe('No answer · voice call')

    const declined = normalizeCall({
      id: 3, caller_id: 1, callee_id: 3, callee_display: 'Ravi', call_type: 'voice',
      status: 'rejected', started_at: '2026-12-19T12:00:00Z',
    }, 1)
    expect(declined.detail).toBe('Declined · voice call')
  })

  it('shows duration only for answered calls and falls back for unknown names', () => {
    const answered = normalizeCall({
      id: 4, caller_id: 1, callee_id: 8, callee_display: 'Unknown', callee_username: 'meera',
      call_type: 'voice', status: 'ended', duration_seconds: 125,
    }, 1)
    expect(answered.peerName).toBe('meera')
    expect(answered.detail).toBe('Outgoing · voice call · 2 min 5 sec')
    expect(normalizeCall({ id: 5, caller_id: 9, callee_id: 1, status: 'ended' }, 1).peerName).toBe('Unknown caller')
  })

  it('sorts newest first, groups by day and dedupes recent people', () => {
    const now = new Date('2026-12-19T18:00:00')
    const calls = normalizeCalls([
      { id: 1, caller_id: 2, callee_id: 1, caller_display: 'Asha', status: 'ended', started_at: '2026-12-18T09:00:00' },
      { id: 2, caller_id: 2, callee_id: 1, caller_display: 'Asha', status: 'missed', started_at: '2026-12-19T09:00:00' },
      { id: 3, caller_id: 1, callee_id: 4, callee_display: 'Dev', status: 'ended', started_at: '2026-12-19T10:00:00' },
    ], 1)
    expect(calls.map((c) => c.id)).toEqual([3, 2, 1])
    expect(groupCallsByDay(calls, now).map((g) => [g.label, g.calls.length])).toEqual([
      ['Today', 2],
      ['Yesterday', 1],
    ])
    expect(recentCallPeople(calls).map((c) => c.peerName)).toEqual(['Dev', 'Asha'])
    expect(callDayLabel(null, now)).toBe('Earlier')
  })

  it('keeps Call again deterministic and merges legacy identity hints', () => {
    const calls = normalizeCalls([
      { id: 10, caller_id: 1, callee_id: null, callee_display: 'Unknown', callee_username: 'kishore', status: 'ended', started_at: '2026-12-19T10:00:00Z', conversation_id: 44 },
      { id: 11, caller_id: 5, callee_id: 1, caller_display: 'Kishore', caller_username: 'kishore', status: 'missed', started_at: '2026-12-19T10:00:00Z', conversation_id: 44 },
      { id: 12, caller_id: 1, callee_id: 6, callee_display: 'Demo', status: 'ended', started_at: '2026-12-19T10:00:00Z' },
    ], 1)
    expect(calls.map((c) => c.id)).toEqual([12, 11, 10])
    const recents = recentCallPeople(calls, 8, [
      { peerId: 5, peerName: 'Kishore', peerUsername: 'kishore', conversationId: 44 },
    ])
    expect(recents.map((c) => [c.peerId, c.peerName])).toEqual([[6, 'Demo'], [5, 'Kishore']])
    expect(recentCallPeople([...calls].reverse(), 8, [
      { peerId: 5, peerName: 'Kishore', peerUsername: 'kishore', conversationId: 44 },
    ]).map((c) => c.peerName)).toEqual(['Demo', 'Kishore'])
  })
})

describe('call state labels and formatting', () => {
  it('formats durations and elapsed time', () => {
    expect(formatCallDuration(9)).toBe('9 sec')
    expect(formatCallDuration(60)).toBe('1 min')
    expect(formatCallDuration(3661)).toBe('1 hr 1 min')
    expect(formatElapsed(65)).toBe('01:05')
    expect(formatElapsed(3661)).toBe('1:01:01')
  })

  it('names phases without inventing quality', () => {
    expect(callPhaseLabel('incoming', 'video')).toBe('Incoming video call')
    expect(callPhaseLabel('calling', 'voice')).toBe('Calling…')
    expect(callPhaseLabel('reconnecting', 'voice')).toContain('trying to reconnect')
    expect(callOutcome('accepted', 'incoming')).toBe('ongoing')
    expect(callOutcome('mystery', 'outgoing')).toBe('unknown')
  })

  it('picks group grid density by participant count', () => {
    expect(groupGridClass(1)).toContain('one')
    expect(groupGridClass(2)).toContain('two')
    expect(groupGridClass(4)).toContain('four')
    expect(groupGridClass(9)).toContain('many')
  })
})
