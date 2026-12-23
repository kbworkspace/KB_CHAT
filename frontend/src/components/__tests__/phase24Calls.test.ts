/**
 * Phase 24 Calls: call links, in-call reactions + raise hand, group
 * screen share, real-stats quality, device check. Util behaviour plus
 * wiring contracts (Escape never ends a call; quality only from stats).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  CALL_REACTIONS,
  callLinkExpiryLabel,
  callLinkUrl,
  callQualityLabel,
  classifyCallQuality,
  isCallReaction,
  makeFloatingReaction,
  pruneReactions,
  sampleCallStats,
  toggleRaisedHand,
} from '../../utils/calls'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const callModal = read('../CallModal.tsx')
const groupModal = read('../GroupCallModal.tsx')
const callsPanel = read('../CallsPanel.tsx')
const callLinkPage = read('../../pages/CallLinkPage.tsx')
const app = read('../../App.tsx')
const chatPage = read('../../pages/ChatPage.tsx')
const css = read('../../index.css')

describe('phase24 reactions + raise hand utils', () => {
  it('allowlist matches the server set', () => {
    expect([...CALL_REACTIONS]).toEqual(['❤️', '👍', '👏', '😂', '😮', '🎉'])
    expect(isCallReaction('👏')).toBe(true)
    expect(isCallReaction('💩')).toBe(false)
    expect(isCallReaction(42)).toBe(false)
  })

  it('floating reactions prune by age and cap', () => {
    const now = 100_000
    const list = [
      makeFloatingReaction('❤️', 'A', false, now - 4000),
      makeFloatingReaction('👍', 'B', false, now - 100),
      makeFloatingReaction('🎉', 'C', true, now),
    ]
    expect(pruneReactions(list, now).map((r) => r.emoji)).toEqual(['👍', '🎉'])
    const many = Array.from({ length: 12 }, (_, i) =>
      makeFloatingReaction('👏', `P${i}`, false, now),
    )
    expect(pruneReactions(many, now)).toHaveLength(8)
  })

  it('raised-hand set toggles immutably', () => {
    const before = new Set([1])
    const after = toggleRaisedHand(before, 2, true)
    expect([...after].sort()).toEqual([1, 2])
    expect([...before]).toEqual([1])
    expect([...toggleRaisedHand(after, 1, false)]).toEqual([2])
  })
})

describe('phase24 quality from real stats only', () => {
  it('no stats -> no label', () => {
    expect(classifyCallQuality({ rttMs: null, jitterMs: null, lossPct: null })).toBeNull()
  })

  it('classifies good/fair/poor by rtt, jitter and loss', () => {
    expect(classifyCallQuality({ rttMs: 80, jitterMs: 5, lossPct: 0 })).toBe('good')
    expect(classifyCallQuality({ rttMs: 350, jitterMs: 5, lossPct: 0 })).toBe('fair')
    expect(classifyCallQuality({ rttMs: 80, jitterMs: 90, lossPct: 0 })).toBe('poor')
    expect(classifyCallQuality({ rttMs: null, jitterMs: null, lossPct: 12 })).toBe('poor')
    expect(callQualityLabel('fair')).toBe('Connection: Fair')
  })

  it('samples candidate-pair rtt + inbound jitter/loss window', () => {
    const report = [
      { type: 'candidate-pair', nominated: true, currentRoundTripTime: 0.12 },
      { type: 'inbound-rtp', jitter: 0.01, packetsLost: 10, packetsReceived: 990 },
      { type: 'outbound-rtp', packetsSent: 500 },
    ]
    const first = sampleCallStats(report, null)
    expect(first.sample.rttMs).toBe(120)
    expect(first.sample.jitterMs).toBe(10)
    expect(first.sample.lossPct).toBeNull() // no window yet
    const second = sampleCallStats(
      [
        { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.2 },
        { type: 'inbound-rtp', jitter: 0.02, packetsLost: 15, packetsReceived: 1085 },
      ],
      first.counters,
    )
    // 5 lost / 100 total in the window = 5%
    expect(second.sample.lossPct).toBe(5)
    expect(classifyCallQuality(second.sample)).toBe('fair')
  })
})

describe('phase24 call link utils', () => {
  it('builds the /call/:token URL', () => {
    expect(callLinkUrl('abc123', 'https://kb-chat-1.onrender.com/')).toBe(
      'https://kb-chat-1.onrender.com/call/abc123',
    )
  })

  it('expiry labels are honest', () => {
    const now = new Date('2026-12-23T00:00:00Z')
    expect(callLinkExpiryLabel({ state: 'revoked', expires_at: null }, now)).toBe('Revoked')
    expect(callLinkExpiryLabel({ state: 'expired', expires_at: null }, now)).toBe('Expired')
    expect(callLinkExpiryLabel({ state: 'active', expires_at: null }, now)).toBe('No expiry')
    expect(
      callLinkExpiryLabel({ state: 'active', expires_at: '2026-12-30T00:00:00Z' }, now),
    ).toBe('Expires in 7 days')
    expect(
      callLinkExpiryLabel({ state: 'active', expires_at: '2026-12-23T05:00:00Z' }, now),
    ).toBe('Expires in 5h')
  })
})

describe('phase24 wiring contracts', () => {
  it('1-1 screen sends/receives reactions and polls real stats', () => {
    expect(callModal).toContain("type: 'call.reaction'")
    expect(callModal).toContain("wsService.on('call.reaction'")
    expect(callModal).toContain('pc.getStats()')
    expect(callModal).toContain('callQualityLabel(quality)')
    // Escape closes the picker only, via the shared panel contract.
    expect(callModal).toContain('usePanelEscape(onClose, true)')
  })

  it('group screen has reactions, raise hand and screen share', () => {
    expect(groupModal).toContain("type: 'group_call.reaction'")
    expect(groupModal).toContain("type: 'group_call.hand'")
    expect(groupModal).toContain('getDisplayMedia')
    expect(groupModal).toContain('Hand up')
    expect(groupModal).toContain('a hand raised')
    // Leave vs End-all confirmation preserved.
    expect(groupModal).toContain('End call for everyone?')
    expect(groupModal).toContain('Leave removes only you')
  })

  it('calls panel offers call link + device check with revoke confirm', () => {
    expect(callsPanel).toContain('Create call link')
    expect(callsPanel).toContain('Test camera &amp; mic')
    expect(callsPanel).toContain("import('uqr')")
    expect(callsPanel).toContain('Revoke it')
    expect(callsPanel).toContain('getUserMedia')
    expect(callsPanel).toContain('Microphone level')
    // Device check stops tracks on close.
    expect(callsPanel).toContain("streamRef.current?.getTracks().forEach((t) => t.stop())")
  })

  it('link landing previews, rings only on tap, resumes after login', () => {
    expect(callLinkPage).toContain('previewLink')
    expect(callLinkPage).toContain('joinLink')
    expect(callLinkPage).toContain('kb_pending_call_link')
    expect(callLinkPage).toContain('kb_pending_call')
    expect(callLinkPage).toContain('Nothing rings until you tap Call')
    expect(app).toContain('path="/call/:token"')
    expect(app).toContain('kb_pending_call_link')
    expect(chatPage).toContain('kb_pending_call')
  })

  it('css has reaction/quality/hand/dialog styles + reduced motion', () => {
    expect(css).toContain('.call-reactions-bar')
    expect(css).toContain('.call-floating-reaction')
    expect(css).toContain('.call-quality-pill')
    expect(css).toContain('.call-tile-hand')
    expect(css).toContain('.calls-dialog')
    expect(css).toContain('.calls-mic-meter-fill')
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.call-floating-reaction \{ animation: none; \}/)
  })
})
