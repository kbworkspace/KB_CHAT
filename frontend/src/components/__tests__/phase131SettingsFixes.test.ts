/**
 * Phase 13.1 — Settings live-fix regressions.
 * 1. Escape in the Share-profile dialog closed Settings entirely
 *    (dialog + panel bubble handlers both fired) and focus did not
 *    visibly return to the share opener.
 * 2. Default timer listed twice in Privacy.
 * 3. Settings search "delete" returned 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { useEscapeKey } from '../../hooks/useDismiss'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const settings = read('src/components/settings/WhatsAppSettings.tsx')
const shared = read('src/components/settings/shared.tsx')
const dismiss = read('src/hooks/useDismiss.ts')
const css = read('src/index.css')

describe('Phase 13.1 Escape closes only the topmost layer', () => {
  let host: HTMLDivElement
  let root: Root

  function Layer({ onClose, active = true }: { onClose: () => void; active?: boolean }) {
    useEscapeKey(onClose, active)
    return null
  }

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const pressEscape = () =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )

  it('dialog Escape does not reach the panel bubble handler (Settings stays open)', () => {
    const panelClose = vi.fn() // ChatPage-style bubble-phase window handler
    const dialogClose = vi.fn()
    window.addEventListener('keydown', panelClose)
    try {
      act(() => {
        root.render(React.createElement(Layer, { onClose: dialogClose }))
      })
      pressEscape()
      expect(dialogClose).toHaveBeenCalledTimes(1)
      expect(panelClose).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', panelClose)
    }
  })

  it('nested layers close one at a time, innermost first', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    act(() => {
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(Layer, { onClose: outer }),
          React.createElement(Layer, { onClose: inner }),
        ),
      )
    })
    pressEscape()
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()
  })

  it('inactive layer does not consume Escape', () => {
    const panelClose = vi.fn()
    const dialogClose = vi.fn()
    window.addEventListener('keydown', panelClose)
    try {
      act(() => {
        root.render(React.createElement(Layer, { onClose: dialogClose, active: false }))
      })
      pressEscape()
      expect(dialogClose).not.toHaveBeenCalled()
      expect(panelClose).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('keydown', panelClose)
    }
  })

  it('hook is capture-phase, topmost-only, and stops propagation', () => {
    expect(dismiss).toContain('escapeStack')
    expect(dismiss).toContain("window.addEventListener('keydown', handler, true)")
    expect(dismiss).toContain('e.stopPropagation()')
    expect(dismiss).toContain('focusVisible: true')
  })
})

describe('Phase 13.1 share dialog focus return', () => {
  it('Escape, X and scrim share one close that refocuses the exact opener', () => {
    expect(settings).toContain('const shareBtnRef = useRef<HTMLButtonElement>(null)')
    expect(settings).toContain('ref={shareBtnRef}')
    expect(settings).toContain('useEscapeKey(closeShare, showQr)')
    expect(settings).toContain('onClick={closeShare}')
    expect(settings).toContain('onClose={closeShare}')
    expect(settings).toContain('shareBtnRef.current?.focus(')
    // Only closeShare itself flips the state; no bare close paths remain.
    expect(settings.match(/setShowQr\(false\)/g)).toHaveLength(1)
  })

  it('panel nav opener has an explicit visible focus ring', () => {
    expect(css).toContain('.panel-nav-btn:focus-visible { outline: 2px solid #c4b5fd; outline-offset: 2px; }')
  })
})

describe('Phase 13.1 privacy timer and search keywords', () => {
  it('Default timer renders once, under Disappearing messages', () => {
    expect(settings.match(/<DefaultTimerRow \/>/g)).toHaveLength(1)
    const quick = shared.slice(shared.indexOf('export function PrivacyQuickSettings'))
    expect(quick).not.toContain('<DefaultTimerRow />')
    expect(settings).toContain('Disappearing messages')
  })

  it('delete / account deletion / logout / clear are searchable, honestly', () => {
    expect(settings).toContain('delete account account deletion remove account')
    expect(settings).toContain("broadcasts: 'broadcast list send many delete remove'")
    expect(settings).toContain('clear local cache size delete erase wipe')
    expect(settings).toContain('logout log out sign out')
    // Phase 17: real delete flow in Accounts Centre, honest scrub copy.
    expect(settings).toContain('Delete account')
    expect(settings).toContain('Delete your account?')
    expect(settings).not.toContain("Account deletion isn't available in Kronizen yet")
  })
})
