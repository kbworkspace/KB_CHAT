/**
 * Phase 11 — Kryzen AI redesign behaviour + contracts.
 * Real /ai page against mocked API contracts; no real AI prompts sent.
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
    status: vi.fn(),
    chatStream: vi.fn(),
    generateImage: vi.fn(),
    analyzeFile: vi.fn(),
    transcribe: vi.fn(),
    smartSearch: vi.fn(),
  },
  agentApi: {
    chat: vi.fn(),
    chatStream: vi.fn(),
    history: vi.fn(),
    conversations: vi.fn(),
    removeConversation: vi.fn(),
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

describe('Phase 11 AI page behaviour', () => {
  it('suggested prompts send immediately and show the user message', async () => {
    ;(agentApi.chatStream as any).mockImplementation(
      async (_msg: string, _cid: any, handlers: any) => {
        handlers.onConversation?.(11, 'mock')
        handlers.onFinal?.('Use the + button.')
        return 'Use the + button.'
      },
    )
    renderPage()
    await act(async () => {})
    const suggestion = [...host.querySelectorAll('button')].find(b => b.textContent === 'How do I create a group?')!
    await act(async () => { click(suggestion) })
    expect(agentApi.chatStream).toHaveBeenCalledWith(
      'How do I create a group?', null, expect.objectContaining({}), expect.any(AbortSignal),
    )
    expect(host.textContent).toContain('How do I create a group?')
    expect(host.textContent).toContain('Use the + button.')
    expect(host.textContent).toContain('Help-guide mode')
  })

  it('mode buttons expose pressed state and the composer is labelled (counter hidden until near limit, Phase 11.5)', async () => {
    renderPage()
    await act(async () => {})
    const image = host.querySelector('button[aria-label="Toggle image generation"]')!
    expect(image.getAttribute('aria-pressed')).toBe('false')
    click(image)
    expect(image.getAttribute('aria-pressed')).toBe('true')
    expect(host.querySelector('label[for="kbai-input"]')?.textContent).toContain('Describe the image')
    // No visible counter row; the limit is announced to screen readers
    // and maxLength still enforces it.
    expect(host.textContent).not.toContain('0/2000')
    expect(host.querySelector('#kbai-composer-hint')?.textContent).toContain('Limit 2000 characters')
    expect((host.querySelector('#kbai-input') as HTMLTextAreaElement).maxLength).toBe(2000)
  })

  it('history dialog lists real conversations; Escape closes only it and returns focus', async () => {
    ;(agentApi.conversations as any).mockResolvedValue({
      success: true,
      data: [{ id: 5, title: 'Trip ideas', message_count: 4, updated_at: new Date().toISOString() }],
    })
    renderPage()
    await act(async () => {})
    const opener = host.querySelector('button[aria-label="AI chat history"]') as HTMLButtonElement
    opener.focus()
    await act(async () => { click(opener) })
    expect(host.textContent).toContain('Trip ideas')
    expect(host.textContent).toContain('4 messages')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('clear asks first, then deletes the server thread', async () => {
    localStorage.setItem('kb_agent_conv_id_42', '11')
    ;(agentApi.history as any).mockResolvedValue({
      success: true,
      data: { messages: [{ role: 'user', content: 'hi', created_at: null }] },
    })
    renderPage()
    await act(async () => {})
    const clear = host.querySelector('button[aria-label="Clear chat"]')!
    click(clear)
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull()
    expect(agentApi.removeConversation).not.toHaveBeenCalled()
    const confirm = [...host.querySelectorAll('button')].find(b => b.textContent === 'Delete chat')!
    await act(async () => { click(confirm) })
    expect(agentApi.removeConversation).toHaveBeenCalledWith(11)
    expect(localStorage.getItem('kb_agent_conv_id_42')).toBeNull()
  })

  it('rejects secret-looking attachments before any upload', async () => {
    renderPage()
    await act(async () => {})
    const input = host.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['SECRET=1'], '.env', { type: 'text/plain' })
    act(() => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(host.textContent).toContain('secret or credential file')
    expect(aiApi.analyzeFile).not.toHaveBeenCalled()
  })

  it('failed chat shows an error with Try again instead of a fake reply', async () => {
    ;(agentApi.chatStream as any).mockRejectedValue(new Error('down'))
    ;(agentApi.chat as any).mockRejectedValue({ code: 'ERR_NETWORK' })
    renderPage()
    await act(async () => {})
    const ta = host.querySelector('textarea') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(ta, 'hello?')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { click(host.querySelector('button[aria-label="Send"]')!) })
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/offline/)
    expect(host.textContent).toContain('Try again')
    expect(host.textContent).not.toContain('Sorry, something went wrong')
  })
})

describe('Phase 11 AI contracts', () => {
  const page = readFileSync(resolve(process.cwd(), 'src/pages/KBAIPage.tsx'), 'utf8')
  const panel = readFileSync(resolve(process.cwd(), 'src/components/AgentPanel.tsx'), 'utf8')
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
  const phase11 = css.slice(css.indexOf('Phase 11'), css.indexOf('Phase 20'))

  it('no glow orbs, gradient text, or gradient bubbles remain', () => {
    for (const src of [page, panel]) {
      expect(src).not.toContain('ambientDrift')
      expect(src).not.toContain('gradient-text')
      expect(src).not.toContain('kryzen-accent-gradient')
      expect(src).not.toContain('AI_PROVIDER')
    }
  })

  it('scoped CSS covers targets and accessibility preferences', () => {
    expect(phase11).toContain('.ai-icon-button { flex-shrink: 0; width: 44px; height: 44px;')
    expect(phase11).toContain('max-width: 860px')
    expect(phase11).toContain('@media (prefers-reduced-motion: reduce)')
    expect(phase11).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(phase11).toContain('@media (prefers-contrast: more)')
    expect(phase11).toContain('@media (forced-colors: active)')
    expect(phase11).not.toContain('linear-gradient')
    expect(phase11).not.toContain('radial-gradient')
  })

  it('Phase 10.2 search focus fix is preserved before Phase 11 CSS', () => {
    expect(css.indexOf('Phase 10.2')).toBeGreaterThan(-1)
    expect(css.indexOf('Phase 10.2')).toBeLessThan(css.indexOf('Phase 11'))
    expect(css).toContain('.calls-search input:focus-visible { outline: none !important; }')
  })
})
