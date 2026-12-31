/**
 * Phase 48 part B — light-theme phone bars + boot splash, Cancel-first
 * shared confirmations (Communities Block / discover Leave /
 * Regenerate, palette Log out, Settings broadcast send), dialog
 * Escape/focus-trap/aria-modal, iOS coarse-pointer input zoom, and
 * the worst sub-44px tap targets in the scoped files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'

vi.mock('../../services/api', () => ({
  aiApi: { generateImage: vi.fn() },
  agentApi: { chat: vi.fn() },
}))

import { CommandPalette } from '../CommandPalette'
import { AiArtDialog } from '../AiArtDialog'
import { IcebreakerSheet } from '../IcebreakerSheet'
import { MemeMaker } from '../MemeMaker'
import { CameraModal } from '../CameraModal'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const css = read('src/index.css')
const communities = read('src/components/CommunitiesPanel.tsx')
const settings = read('src/components/settings/WhatsAppSettings.tsx')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  ;(URL as any).createObjectURL = vi.fn(() => 'blob:meme')
  ;(URL as any).revokeObjectURL = vi.fn()
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

function render(el: React.ReactElement) {
  act(() => { root.render(el) })
}

function escapeFrom(el: Element) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
}

function buttonByText(text: string): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
  if (!btn) throw new Error(`no button "${text}"`)
  return btn as HTMLButtonElement
}

describe('Phase 48B light theme on phones (index.css)', () => {
  it('mobile opaque bars are dark only outside light theme, white in light', () => {
    expect(css).toContain('html:not([data-theme="light"]) .chat-header {\n    background: #06060e !important;')
    expect(css).toContain('html:not([data-theme="light"]) .bottom-nav {\n    background: #06060e !important;')
    expect(css).toContain('html[data-theme="light"] .chat-header,\n  html[data-theme="light"] .bottom-nav {\n    background: #ffffff !important;')
    // No unscoped forced-dark bar rule survives.
    expect(css).not.toMatch(/\n  \.chat-header \{\n    background: #06060e/)
    expect(css).not.toMatch(/\n  \.bottom-nav \{\n    background: #06060e/)
  })

  it('boot splash is light end to end in light theme', () => {
    expect(css).toContain('html[data-theme="light"] .boot-overlay { background: var(--bg-primary); }')
    expect(css).toContain('html[data-theme="light"] .boot-tagline { color: var(--text-secondary); }')
    expect(css).toContain('html[data-theme="light"] .boot-overlay [role="status"] { color: var(--text-secondary) !important; }')
    // Dark splash untouched.
    expect(css).toContain('.boot-overlay {')
    expect(css).toContain('background: #040406;')
    expect(css).toContain('.boot-wordmark {')
  })

  it('coarse-pointer fields floor at 16px with specificity over composer/tailwind', () => {
    const block = css.slice(css.indexOf('Phase 48 (part B)'))
    expect(block).toContain('@media (pointer: coarse) {')
    expect(block).toContain(
      'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="file"]):not([type="hidden"])',
    )
    expect(block).toContain('textarea:not([hidden])')
    expect(block).toContain('select:not([hidden])')
    expect(block).toContain('font-size: max(16px, 1em);')
    // It is the last word in the file, so (0,1,1) textarea/select win
    // ties against two-part selectors and beat .composer-textarea.
    expect(css.indexOf('@media (pointer: coarse)')).toBeGreaterThan(css.indexOf('.composer-textarea {'))
    // Composer single-line geometry argument pinned: 44px floor stays.
    expect(css).toContain('.composer-textarea { min-height: 44px; line-height: 1.4; }')
  })

  it('shared confirm primary + Communities member actions reach 44px+', () => {
    expect(css).toContain('.confirm-primary {')
    expect(css).toMatch(/\.confirm-primary \{\n  flex: 1; min-height: 48px;/)
    expect(css).toMatch(/\.communities-member-actions button, \.communities-ann-actions button \{\n  display: inline-flex; align-items: center; gap: 4px;\n  \/\* Phase 48[^\n]*\n  min-height: 44px;/)
    expect(communities).toContain('minHeight: 44')
    expect(communities).not.toContain('minHeight: 28')
  })
})

describe('Phase 48B Communities confirmations (source shape)', () => {
  it('Block, discover Leave/Cancel and Regenerate use the shared ConfirmDialog', () => {
    expect(communities).toContain("import { ConfirmDialog } from './ConfirmDialog'")
    expect(communities).toContain("setSharedConfirm({ kind: 'block', userId: m.user_id, userName: name, busy: false })")
    expect(communities).toContain("setSharedConfirm({ kind: 'discoverLeave', community: c, busy: false })")
    expect(communities).toContain("setSharedConfirm({ kind: 'regenerateInvite', community: c, busy: false })")
    // Rendered in both detail and list (discover) returns.
    expect(communities.match(/\{sharedConfirmDialog\}/g)).toHaveLength(2)
    // Panel Escape handler yields to the confirm.
    expect(communities).toContain('if (sharedConfirm) return')
  })

  it('no direct unconfirmed paths remain for those three actions', () => {
    expect(communities).not.toContain('onClick={() => leaveCommunity(c)}')
    expect(communities).not.toContain("onClick={() => manageInvite(c, 'create')}")
    // Regenerate warns the old link dies; first create stays direct.
    expect(communities).toContain('The old invite link and QR code will stop working immediately')
    expect(communities).toContain(": manageInvite(c, 'create')}")
    expect(communities).toContain("'Cancel request'")
    expect(communities).toContain("'Leave community'")
  })
})

describe('Phase 48B Settings broadcast send confirmation (source shape)', () => {
  it('send button and Enter route through requestSend with name + count', () => {
    expect(settings).toContain('const requestSend = (l: any) => {')
    expect(settings).toContain('typeof l.member_count === \'number\'')
    expect(settings).toContain('Array.isArray(l.member_ids)')
    expect(settings).toContain('onClick={() => requestSend(l)}')
    expect(settings).toContain('requestSend(l)\n                    }')
    expect(settings).not.toContain('onClick={() => send(l.id)}')
    expect(settings).toContain('confirmLabel="Send broadcast"')
    expect(settings).toContain('tone="primary"')
    expect(settings).toContain('each as a private 1-1 chat. It cannot be unsent.')
  })
})

describe('Phase 48B command palette Log out confirmation', () => {
  it('row click asks first, Cancel is focused, Escape closes only the confirm', () => {
    const onLogout = vi.fn()
    const onClose = vi.fn()
    render(React.createElement(CommandPalette, {
      open: true,
      onClose,
      commands: [
        { id: 'logout', label: 'Log out', icon: null, action: onLogout, category: 'Account' },
      ],
    }))
    act(() => { buttonByText('Log out').click() })
    expect(onLogout).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    const cancel = buttonByText('Cancel')
    expect(document.activeElement).toBe(cancel)
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull()

    // Enter while the confirm owns the keyboard must not re-fire logout.
    act(() => {
      cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(onLogout).not.toHaveBeenCalled()

    escapeFrom(cancel)
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(host.querySelector('input[aria-label="Search commands"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(onLogout).not.toHaveBeenCalled()
  })

  it('confirming Log out runs the action once and closes the palette', () => {
    const onLogout = vi.fn()
    const onClose = vi.fn()
    render(React.createElement(CommandPalette, {
      open: true,
      onClose,
      commands: [
        { id: 'logout', label: 'Log out', icon: null, action: onLogout, category: 'Account' },
        { id: 'one', label: 'One', icon: null, action: vi.fn(), category: 'Actions' },
      ],
    }))
    act(() => { buttonByText('Log out').click() })
    act(() => { buttonByText('Cancel').click() })
    expect(onLogout).not.toHaveBeenCalled()
    act(() => { buttonByText('Log out').click() })
    // The confirm's own Log out button is the last matching button.
    const confirms = Array.from(host.querySelectorAll('button')).filter((b) => b.textContent?.trim() === 'Log out')
    act(() => { (confirms[confirms.length - 1] as HTMLButtonElement).click() })
    expect(onLogout).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Phase 48B dialogs: Escape only itself, trap, aria-modal', () => {
  it.each([
    ['AiArtDialog', () => React.createElement(AiArtDialog, { onClose: vi.fn(), onPick: vi.fn() }), 'Generate AI art'],
    ['IcebreakerSheet', () => React.createElement(IcebreakerSheet, { conversationId: 1, onClose: vi.fn(), onUsed: vi.fn() }), 'Break the ice'],
    ['MemeMaker', () => React.createElement(MemeMaker, { file: new File(['x'], 'x.jpg', { type: 'image/jpeg' }), onClose: vi.fn(), onSend: vi.fn() }), 'Meme maker'],
    ['CameraModal', () => React.createElement(CameraModal, { onClose: vi.fn(), onCapture: vi.fn() }), 'Take a photo'],
  ])('%s is a labelled modal dialog', (_name, make, label) => {
    render(make())
    const dialog = host.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.getAttribute('aria-modal')).toBe('true')
    expect(dialog?.getAttribute('aria-label')).toBe(label)
  })

  it('Icebreaker Escape closes only the sheet, not a parent bubble handler', () => {
    const onClose = vi.fn()
    const parentEscape = vi.fn()
    window.addEventListener('keydown', parentEscape)
    try {
      render(React.createElement(IcebreakerSheet, { conversationId: 1, onClose, onUsed: vi.fn() }))
      const close = host.querySelector('button[aria-label="Close icebreakers"]')!
      escapeFrom(close)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(parentEscape).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', parentEscape)
    }
  })

  it('AiArt, MemeMaker and Camera Escape each call only their onClose', async () => {
    const artClose = vi.fn()
    render(React.createElement(AiArtDialog, { onClose: artClose, onPick: vi.fn() }))
    escapeFrom(host.querySelector('button[aria-label="Close"]')!)
    expect(artClose).toHaveBeenCalledTimes(1)

    const memeClose = vi.fn()
    render(React.createElement(MemeMaker, {
      file: new File(['x'], 'x.jpg', { type: 'image/jpeg' }), onClose: memeClose, onSend: vi.fn(),
    }))
    escapeFrom(host.querySelector('button[aria-label="Close meme maker"]')!)
    expect(memeClose).toHaveBeenCalledTimes(1)

    const camClose = vi.fn()
    render(React.createElement(CameraModal, { onClose: camClose, onCapture: vi.fn() }))
    // Let the unsupported-camera rejection settle inside act.
    await act(async () => { await Promise.resolve() })
    escapeFrom(host.querySelector('button[aria-label="Close camera"]')!)
    expect(camClose).toHaveBeenCalledTimes(1)
  })

  it('MemeMaker Tab wraps inside the dialog (focus trap)', () => {
    render(React.createElement(MemeMaker, {
      file: new File(['x'], 'x.jpg', { type: 'image/jpeg' }), onClose: vi.fn(), onSend: vi.fn(),
    }))
    const close = host.querySelector('button[aria-label="Close meme maker"]') as HTMLButtonElement
    const inputs = Array.from(host.querySelectorAll('input')) as HTMLInputElement[]
    const last = inputs[inputs.length - 1]
    act(() => { last.focus() })
    act(() => {
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(close)
    act(() => {
      close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(last)
  })

  it('worst tap targets in the dialogs are at least 44px (source shape)', () => {
    const art = read('src/components/AiArtDialog.tsx')
    const meme = read('src/components/MemeMaker.tsx')
    const cam = read('src/components/CameraModal.tsx')
    expect(art).toContain('min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full')
    expect(art).not.toContain('min-h-[40px]')
    expect(meme).toContain('min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full')
    expect(meme.match(/min-h-\[44px\]/g)?.length).toBeGreaterThanOrEqual(5)
    expect(cam).toContain('min-w-[44px] min-h-[44px] p-3 flex items-center justify-center rounded-full')
    for (const src of [art, read('src/components/IcebreakerSheet.tsx'), meme, cam]) {
      expect(src).toContain('useEscapeKey(onClose, true)')
      expect(src).toContain('useFocusTrap(dialogRef, true)')
      expect(src).toContain('aria-modal="true"')
    }
  })
})
