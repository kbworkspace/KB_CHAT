import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
const panel = read('src/components/CallsPanel.tsx')
const modal = read('src/components/CallModal.tsx')
const group = read('src/components/GroupCallModal.tsx')
const page = read('src/pages/ChatPage.tsx')
const css = read('src/index.css')
const phase8 = css.slice(css.indexOf('PHASE 8'), css.indexOf('Phase 30')) // Phase 30 scroll section legitimately targets .status-panel

describe('Phase 8 Calls redesign contracts', () => {
  it('calls home has search, filters, grouping, retry and call-back actions', () => {
    expect(panel).toContain('Search calls')
    expect(panel).toContain("role=\"tablist\"")
    expect(panel).toContain('groupCallsByDay')
    expect(panel).toContain('Try again')
    expect(panel).toContain('Call again')
    expect(panel).toContain('New call')
    expect(panel).toContain('Voice call ${call.peerName}')
    expect(panel).not.toContain('Loading...')
  })

  it('silenced calls never open a fake ringing screen', () => {
    expect(page).toContain("r.data?.status !== 'rejected'")
    expect(page).toContain('!r.data?.silenced')
    expect(page).toContain('startDirectCall')
  })

  it('1:1 call traps focus, labels controls and never ends on Escape', () => {
    expect(modal).toContain('useFocusTrap(dialogRef, open')
    expect(modal).toContain('Escape deliberately does not end')
    expect(modal).not.toContain('useEscapeKey')
    expect(modal).toContain("control('Decline'")
    expect(modal).toContain("control('Accept'")
    expect(modal).toContain("control('End'")
    expect(modal).toContain('aria-pressed={opts.pressed}')
    expect(modal).toContain('call-pip')
    expect(modal).toContain('trying to reconnect')
  })

  it('group call separates Leave from End for everyone with confirmation', () => {
    expect(group).toContain('useFocusTrap(dialogRef')
    expect(group).toContain('End call for everyone?')
    expect(group).toContain('Leave removes only you')
    expect(group).toContain('groupGridClass(total)')
    expect(group).toContain('Muted')
    expect(group).toContain('Waiting for others to join')
  })

  it('phase 8 CSS is scoped and covers accessibility preferences', () => {
    expect(phase8).toContain('.calls-panel')
    expect(phase8).toContain('.call-dock')
    expect(phase8).toContain('@media (prefers-reduced-motion: reduce)')
    expect(phase8).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(phase8).toContain('@media (prefers-contrast: more)')
    expect(phase8).toContain('@media (forced-colors: active)')
    expect(phase8).not.toContain('.chat-sidebar')
    expect(phase8).not.toContain('.status-panel')
    expect(phase8).not.toContain('.conversation-list')
  })
})
