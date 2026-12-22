/**
 * Phase 11.1 — AI delete safety + visual fixes.
 * Backend delete is a hard cascade with no restore, so history trash
 * and Clear must confirm first; Cancel is the safe default focus.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

vi.mock('../../services/api', () => ({
  aiApi: {
    status: vi.fn(), chatStream: vi.fn(), generateImage: vi.fn(),
    analyzeFile: vi.fn(), transcribe: vi.fn(), smartSearch: vi.fn(),
  },
  agentApi: {
    chat: vi.fn(), chatStream: vi.fn(), history: vi.fn(),
    conversations: vi.fn(), removeConversation: vi.fn(),
  },
}))

import KBAIPage from '../../pages/KBAIPage'
import { aiApi, agentApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'

let host: HTMLDivElement
let root: Root

function renderPage() {
  act(() => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ai'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/ai', element: React.createElement(KBAIPage) }),
          React.createElement(Route, { path: '/chat', element: React.createElement('div', null, 'chat') }),
        ),
      ),
    )
  })
}

function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}

function escape() {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
}

const daysAgo = (n: number) => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return d.toISOString()
}

async function openHistoryWith(rows: any[]) {
  ;(agentApi.conversations as any).mockResolvedValue({ success: true, data: rows })
  renderPage()
  await act(async () => {})
  const opener = host.querySelector('button[aria-label="AI chat history"]') as HTMLButtonElement
  opener.focus()
  await act(async () => { click(opener) })
  return opener
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  if (!window.HTMLElement.prototype.scrollTo) {
    ;(window.HTMLElement.prototype as any).scrollTo = vi.fn()
  }
  ;(agentApi.history as any).mockResolvedValue({ success: false })
  ;(agentApi.conversations as any).mockResolvedValue({ success: true, data: [] })
  ;(agentApi.removeConversation as any).mockResolvedValue({ success: true, data: {} })
  ;(aiApi.status as any).mockResolvedValue({ success: true, data: { live: false } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 42, username: 'me', display_name: 'Me' } as any })
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

describe('Phase 11.1 AI delete safety', () => {
  it('history shows total + group counts; trash opens confirmation without deleting', async () => {
    await openHistoryWith([
      { id: 5, title: 'Hi', message_count: 2, updated_at: daysAgo(0) },
      { id: 6, title: 'Yesterday chat', message_count: 3, updated_at: daysAgo(1) },
      { id: 7, title: 'Old chat', message_count: 1, updated_at: daysAgo(9) },
    ])
    expect(host.textContent).toContain('3 saved chats total')
    expect(host.textContent).toContain('Today · 1')
    expect(host.textContent).toContain('Yesterday · 1')
    expect(host.textContent).toContain('Earlier · 1')

    const trash = host.querySelector('button[aria-label="Delete AI chat Hi"]') as HTMLButtonElement
    trash.focus()
    click(trash)
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Delete “Hi”?')
    expect(dialog.textContent).toContain('permanently deletes 2 messages')
    expect(dialog.textContent).toContain('cannot be undone and there is no restore')
    expect(agentApi.removeConversation).not.toHaveBeenCalled()
    // Safe default: Cancel receives focus, not the destructive button.
    const cancel = [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!
    expect(document.activeElement).toBe(cancel)
  })

  it('Cancel and Escape close only the confirmation and return focus to the trash', async () => {
    await openHistoryWith([
      { id: 5, title: 'Hi', message_count: 2, updated_at: daysAgo(0) },
    ])
    const trash = host.querySelector('button[aria-label="Delete AI chat Hi"]') as HTMLButtonElement
    trash.focus()
    click(trash)
    const cancel = [...host.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!
    click(cancel)
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.activeElement).toBe(trash)
    expect(agentApi.removeConversation).not.toHaveBeenCalled()

    click(trash)
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull()
    escape()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(host.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.activeElement).toBe(trash)
    expect(agentApi.removeConversation).not.toHaveBeenCalled()
  })

  it('confirming deletes exactly once and removes the row', async () => {
    await openHistoryWith([
      { id: 5, title: 'Hi', message_count: 2, updated_at: daysAgo(0) },
      { id: 6, title: 'Keep me', message_count: 1, updated_at: daysAgo(0) },
    ])
    click(host.querySelector('button[aria-label="Delete AI chat Hi"]')!)
    const confirm = [...host.querySelectorAll('button')]
      .find(b => b.textContent === 'Delete chat permanently')!
    await act(async () => { click(confirm) })
    expect(agentApi.removeConversation).toHaveBeenCalledTimes(1)
    expect(agentApi.removeConversation).toHaveBeenCalledWith(5)
    expect(host.textContent).not.toContain('Delete AI chat Hi')
    expect(host.textContent).toContain('Keep me')
    expect(host.textContent).toContain('1 saved chat total')
  })

  it('empty history is honest with a zero total', async () => {
    await openHistoryWith([])
    expect(host.textContent).toContain('0 saved chats total')
    expect(host.textContent).toContain('No saved AI chats yet')
  })

  it('Clear names the chat and count, focuses Cancel, Escape returns to Clear', async () => {
    localStorage.setItem('kb_agent_conv_id_42', '11')
    ;(agentApi.history as any).mockResolvedValue({
      success: true,
      data: {
        messages: [
          { role: 'user', content: 'Hi', created_at: null },
          { role: 'assistant', content: 'Hello', created_at: null },
        ],
      },
    })
    renderPage()
    await act(async () => {})
    const clear = host.querySelector('button[aria-label="Clear chat"]') as HTMLButtonElement
    clear.focus()
    click(clear)
    const dialog = host.querySelector('[role="alertdialog"]')!
    expect(dialog.textContent).toContain('Delete “Hi”?')
    expect(dialog.textContent).toContain('permanently deletes 2 messages')
    expect(dialog.textContent).toContain('no restore')
    const cancel = [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!
    expect(document.activeElement).toBe(cancel)
    expect(agentApi.removeConversation).not.toHaveBeenCalled()
    escape()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.activeElement).toBe(clear)
    expect(agentApi.removeConversation).not.toHaveBeenCalled()
  })
})

describe('Phase 11.1 visual contracts', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
  const block = css.slice(css.indexOf('Phase 11.1'))
  const panel = readFileSync(resolve(process.cwd(), 'src/components/AgentPanel.tsx'), 'utf8')

  it('AI composer has a single focus ring; inner textarea adds none', () => {
    expect(block).toContain('.ai-composer:focus-within {')
    expect(block).toContain('outline: 2px solid var(--focus-ring, #d8ccff);')
    expect(block).toContain('.ai-textarea:focus-visible { outline: none !important; }')
    expect(block).toContain('.ai-panel-textarea:focus-visible, .ai-panel-input:focus-visible {')
    expect(block).toContain('@media (forced-colors: active)')
    expect(block).toContain('outline: 3px solid Highlight !important;')
    expect(panel).toContain('ai-panel-textarea')
    expect(panel).not.toContain('focus:ring-2')
  })

  it('desktop rail fits the full selected Communities label', () => {
    expect(block).toContain('.desktop-nav { flex-basis: 116px; width: 116px; }')
    expect(block).toContain('.desktop-nav-item { padding-inline: 2px; }')
    expect(block).toContain('.desktop-nav-label { overflow: visible; text-overflow: clip; }')
    expect(block.slice(0, block.indexOf('Phase 12'))).not.toContain('text-overflow: ellipsis')
  })
})

describe('Phase 11.1 mobile AI header layout', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
  const block = css.slice(css.indexOf('Phase 11.1 mobile AI header'))
  const page = readFileSync(resolve(process.cwd(), 'src/pages/KBAIPage.tsx'), 'utf8')

  it('narrow header is a grid: one main row, detail full-width below', () => {
    expect(block).toContain('@media (max-width: 767px)')
    expect(block).toContain('grid-template-columns: 44px 32px minmax(0, 1fr) auto 44px 44px;')
    expect(block).toContain('"back face title pill history new"')
    expect(block).toContain('"detail detail detail detail detail detail"')
    expect(block).toContain('.ai-header-text { display: contents; }')
    expect(block).toContain('.ai-header .ai-subtitle { grid-area: detail; min-width: 0; overflow-wrap: anywhere; }')
    // Clear chat joins the detail row, never squeezes the main row.
    expect(block).toContain('.ai-header .ai-header-inner:has(.ai-header-clear)')
    expect(block).toContain('"detail detail detail detail detail clear"')
  })

  it('title and pill never wrap; controls stay 44px; face shrinks', () => {
    expect(block).toContain('.ai-header .ai-title { grid-area: title; white-space: nowrap; }')
    expect(block).toContain('.ai-header .ai-status-pill { grid-area: pill; white-space: nowrap; }')
    expect(css).toContain('.ai-icon-button { flex-shrink: 0; width: 44px; height: 44px;')
    expect(block).toContain('.ai-header-face .ai-face { width: 32px !important; height: 32px !important; }')
    expect(block).toContain('@media (max-width: 430px)')
    expect(block).toContain('@media (max-width: 359px)')
    expect(block).toContain('padding-top: max(8px, env(safe-area-inset-top));')
  })

  it('header elements carry grid-area classes; detail wording retained', () => {
    // Phase 11.5 removed the decorative header face (compact header).
    for (const cls of ['ai-header-back', 'ai-header-history', 'ai-header-new', 'ai-header-clear']) {
      expect(page).toContain(cls)
    }
    expect(page).toContain('<h1 className="ai-title">Kronizen AI</h1>')
    expect(page).toContain('status.detail')
    expect(page).toContain('status.pill')
  })

  it('mode pills, composer hint and suggestions fit narrow widths', () => {
    expect(block).toContain('.ai-mode-row { flex-wrap: wrap; }')
    expect(block).toContain('.ai-composer-hint { flex-wrap: wrap; }')
    expect(block).toContain('.ai-suggestion { max-width: 100%; overflow-wrap: anywhere; }')
    // Composer already respects the bottom safe area.
    expect(css).toContain('padding-bottom: max(12px, env(safe-area-inset-bottom))')
  })
})
