/**
 * Phase 51 Calls (section-by-section improvement, local only):
 * honest failure states, destructive-confirmation contract, dialog
 * focus/Escape layers, device-check cleanup, premium action cards.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const panel = read('../CallsPanel.tsx')
const group = read('../GroupCallModal.tsx')
const linkPage = read('../../pages/CallLinkPage.tsx')
const css = read('../../index.css')

describe('phase51 honest failure states', () => {
  it('malformed history payload is an error, never a fake empty list', () => {
    expect(panel).toContain('r.success && Array.isArray(r.data)')
    expect(panel).not.toContain('Array.isArray(r.data) ? r.data : []')
  })

  it('malformed call-links payload keeps shown links and flags error', () => {
    expect(panel).toContain('r?.success && Array.isArray(r.data)')
    expect(panel).toContain('this list may be incomplete')
  })

  it('group End-all failure stays in the call with an honest error', () => {
    expect(group).toContain("if (!r?.success) throw new Error")
    expect(group).toContain('Could not end the call for everyone')
    expect(group).not.toContain('try { await groupCallsApi.end(session.id) } catch {}')
  })

  it('call-link landing offers a real retry and rejects malformed previews', () => {
    expect(linkPage).toContain('onClick={loadPreview}')
    expect(linkPage).toContain('Try again')
    expect(linkPage).toContain('r.data.state')
    expect(linkPage).toContain('role="status"')
  })

  it('speaker test failure is reported, not silent', () => {
    expect(panel).toContain('Could not play the test sound')
    expect(panel).toContain('Test sound is not available in this browser.')
  })
})

describe('phase51 destructive confirmation + layers', () => {
  it('revoke confirm is Keep-first, focused, busy-guarded', () => {
    const keep = panel.indexOf('Keep link')
    const revoke = panel.indexOf('Revoke it')
    expect(keep).toBeGreaterThan(-1)
    expect(keep).toBeLessThan(revoke)
    expect(panel).toContain('keepLinkRef.current?.focus()')
    expect(panel).toContain('revokingId != null')
    expect(panel).toContain('still works. Try again.')
  })

  it('Escape cancels the revoke confirm before closing the dialog', () => {
    expect(panel).toContain('if (confirmRevokeId != null) setConfirmRevokeId(null); else onClose()')
  })

  it('calls dialogs trap focus', () => {
    expect(panel).toContain("useFocusTrap(dialogRef, true, 'container')")
  })

  it('group End-all confirm focuses Keep call and Escape only cancels it', () => {
    expect(group).toContain('keepCallRef.current?.focus()')
    expect(group).toContain('setConfirmEndAll(false); setEndAllError(null)')
    expect(group).toContain('disabled={endAllBusy}')
  })
})

describe('phase51 device check cleanup', () => {
  it('a stream arriving after the dialog closed is stopped immediately', () => {
    expect(panel).toContain('aliveRef')
    expect(panel).toContain('stream.getTracks().forEach((t) => t.stop())')
  })
})

describe('phase51 premium visible improvement', () => {
  it('call link + device check are premium action cards, not chips', () => {
    expect(panel).toContain('calls-action-card')
    expect(panel).toContain('Share a link, they ring you')
    expect(panel).toContain('Check before you call')
    expect(panel).not.toContain('calls-action-chip')
    expect(css).toContain('.calls-action-card')
    expect(css).toContain('grid-template-columns: 1fr 1fr')
    expect(css).toContain('@media (max-width: 420px)')
  })
})

const callModal = read('../CallModal.tsx')
const push = read('../../utils/push.ts')
const sw = read('../../../public/firebase-messaging-sw.js')
const backendCalls = read('../../../../backend/app/api/calls.py')
const fcm = read('../../../../backend/app/utils/fcm.py')

describe('phase51 instant touch + color tone', () => {
  it('call controls react on touch-down with no tap delay', () => {
    expect(css).toContain('touch-action: manipulation')
    expect(css).toContain('-webkit-tap-highlight-color: transparent')
    expect(css).toContain('.calls-icon-btn:active')
    expect(css).toContain('.call-control:active:not(:disabled)')
    expect(css).toContain('transition: transform 60ms')
  })

  it('pressed accept/end tones stay green/red and reduced-motion is honoured', () => {
    expect(css).toContain('.call-control-accept:active:not(:disabled) { background: #22c55e; }')
    expect(css).toContain('.call-control-danger:active:not(:disabled) { background: #ef4444; }')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
  })
})

describe('phase51 incoming-call notification path', () => {
  it('incoming ring vibrates like a real phone call and stops with the ring', () => {
    expect(callModal).toContain('navigator.vibrate?.([400, 200, 400])')
    expect(callModal).toContain('navigator.vibrate?.(0)')
  })

  it('backend always sends the high-priority call push (backgrounded socket still rings)', () => {
    expect(backendCalls).toContain('always send the high-priority call push')
    expect(backendCalls).not.toContain('online = manager.is_online(callee_id)')
    expect(backendCalls).toContain('category="call"')
  })

  it('FCM call payload uses the calls channel, ring sound and 45s TTL', () => {
    expect(fcm).toContain('"channel_id": "calls"')
    expect(fcm).toContain('"sound": "default"')
    expect(fcm).toContain('"ttl": "45s"')
  })

  it('APK creates the high-importance calls channel; web/SW call alerts persist + vibrate', () => {
    expect(push).toContain("id: 'calls'")
    expect(push).toContain('importance: 5')
    expect(push).toContain('requireInteraction: true')
    expect(sw).toContain('requireInteraction: !!isCall')
    expect(sw).toContain('vibrate: isCall ? [400, 200, 400, 200, 400]')
  })
})
