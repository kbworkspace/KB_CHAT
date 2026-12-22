/**
 * Phase 11.2 — Kryzen AI premium polish.
 * Calmer empty state, card-grid suggestions, segmented modes with a
 * non-colour selected cue, client-side history search, and CSS
 * contracts for narrow widths. Delete confirmation (11.1) untouched.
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
import { agentApi, aiApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'
import { filterAiConversations, type AiConversationSummary } from '../../utils/ai'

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

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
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
  ;(aiApi.status as any).mockResolvedValue({ success: true, data: { live: true, model: 'test-model' } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 42, username: 'me', display_name: 'Me' } as any })
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

describe('Phase 11.2 empty state + suggestions', () => {
  it('greeting hierarchy, short honest copy, six suggestion cards', async () => {
    renderPage()
    await act(async () => {})
    expect(host.querySelector('.ai-empty-greeting')?.textContent).toBe('Hi Me')
    expect(host.querySelector('.ai-empty-title')?.textContent).toBe('How can I help?')
    expect(host.querySelector('.ai-empty-note')?.textContent)
      .toContain('Ask about Kronizen, search your chats, analyze a file, or create an image.')
    expect(host.querySelector('.ai-empty-privacy')?.textContent)
      .toContain("AI can make mistakes")
    expect(host.querySelector('.ai-empty-privacy')?.textContent)
      .toContain("Don't share passwords or secret keys.")
    const cards = [...host.querySelectorAll('.ai-suggestions .ai-suggestion')]
    expect(cards).toHaveLength(6)
    expect(cards[0].textContent).toContain('How do I create a group?')
    expect(host.querySelector('.ai-suggestions')?.getAttribute('aria-label')).toBe('Suggested prompts')
    // Smaller, calmer mark than the old 64px empty-state face.
    const page = readFileSync(resolve(process.cwd(), 'src/pages/KBAIPage.tsx'), 'utf8')
    expect(page).toContain('<AiFace size={48} state="idle" />')
    expect(page).not.toContain('<AiFace size={64}')
  })

  it('modes are a segmented group; selected carries a check, labels fit', async () => {
    renderPage()
    await act(async () => {})
    const group = host.querySelector('[role="group"][aria-label="AI mode"]')!
    const buttons = [...group.querySelectorAll('.ai-mode-button')] as HTMLButtonElement[]
    expect(buttons.map(b => b.textContent?.trim())).toEqual(['Chat', 'Image', 'Search'])
    expect(buttons.map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
    for (const b of buttons) expect(b.querySelector('.ai-mode-check')).not.toBeNull()
    click(buttons[1])
    expect(buttons.map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    expect(buttons[1].className).toContain('is-active')
  })
})

describe('Phase 11.2 history search (loaded chats only)', () => {
  const rows = [
    { id: 5, title: 'Group help', message_count: 2, updated_at: new Date().toISOString() },
    { id: 6, title: 'Polls question', message_count: 3, updated_at: new Date().toISOString() },
  ]

  it('filters by title, shows matching count, clear restores, no-match is honest', async () => {
    ;(agentApi.conversations as any).mockResolvedValue({ success: true, data: rows })
    renderPage()
    await act(async () => {})
    await act(async () => { click(host.querySelector('button[aria-label="AI chat history"]')!) })
    expect(host.textContent).toContain('2 saved chats total')
    const input = host.querySelector('#kbai-history-search') as HTMLInputElement
    expect(input).not.toBeNull()
    typeInto(input, 'poll')
    expect(host.textContent).toContain('1 matching chat')
    expect(host.textContent).toContain('Polls question')
    expect(host.textContent).not.toContain('Group help')
    // Total stays honest while filtering.
    expect(host.textContent).toContain('2 saved chats total')
    typeInto(input, 'zzz')
    expect(host.textContent).toContain('0 matching chats')
    expect(host.textContent).toContain('No saved chats match “zzz”')
    click(host.querySelector('button[aria-label="Clear history search"]')!)
    expect(host.textContent).toContain('Group help')
    expect(host.textContent).toContain('Polls question')
    // Search never deletes or refetches.
    expect(agentApi.removeConversation).not.toHaveBeenCalled()
    expect(agentApi.conversations).toHaveBeenCalledTimes(1)
  })

  it('filterAiConversations is case-insensitive and empty query returns all', () => {
    const list: AiConversationSummary[] = [
      { id: 1, title: 'Group Help', messageCount: 1, updatedAt: null },
      { id: 2, title: 'Other', messageCount: 1, updatedAt: null },
    ]
    expect(filterAiConversations(list, '  group ')).toEqual([list[0]])
    expect(filterAiConversations(list, '')).toEqual(list)
    expect(filterAiConversations(list, 'nope')).toEqual([])
  })
})

describe('Phase 11.2 visual contracts', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
  const block = css.slice(css.indexOf('Phase 11.2'))
  const panel = readFileSync(resolve(process.cwd(), 'src/components/AgentPanel.tsx'), 'utf8')

  it('calm mark: desaturated solid, no glow shadow', () => {
    expect(block).toContain('.ai-page .ai-face, .agent-panel .ai-face {')
    expect(block).toContain('color-mix(in srgb, var(--accent-primary, #7c5cfc) 68%, #23232e)')
    expect(block).toContain('box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.14);')
  })

  it('suggestion grid: 2 columns where they fit, 1 when narrow, 44px+', () => {
    expect(block).toContain('grid-template-columns: repeat(auto-fit, minmax(158px, 1fr));')
    expect(block).toContain('@media (max-width: 430px)')
    expect(block).toContain('grid-template-columns: repeat(auto-fit, minmax(148px, 1fr));')
    expect(block).toContain('.ai-suggestion {')
    expect(block).toContain('min-height: 56px;')
    expect(panel).toContain('<AiSuggestions')
    expect(panel).toContain('<AiFace size={40} state="idle" />')
  })

  it('segmented modes keep the check cue at 320px', () => {
    expect(block).toContain('.ai-mode-row {')
    expect(block).toContain('border-radius: 999px;')
    expect(block).toContain('.ai-mode-button .ai-mode-check { visibility: hidden;')
    expect(block).toContain('.ai-mode-button.is-active .ai-mode-check { visibility: visible; }')
    expect(block).toContain('@media (max-width: 380px)')
    expect(block).toContain('.ai-mode-button svg:not(.ai-mode-check) { display: none; }')
  })

  it('composer/conversation/scroll/history polish + accessibility media', () => {
    expect(block).toContain('.ai-composer {')
    expect(block).toContain('border-radius: 24px;')
    expect(block).toContain('.ai-send-button { border-radius: 999px; }')
    expect(block).toContain('.ai-message.is-assistant .ai-message-body {')
    expect(block).toContain('background: transparent;')
    expect(block).toContain('.ai-scroll-bottom {')
    expect(block).toContain('width: 44px; height: 44px;')
    expect(block).toContain('.ai-history-search:focus-within { outline: 2px solid var(--focus-ring, #d8ccff);')
    expect(block).toContain('@media (prefers-reduced-motion: reduce)')
    expect(block).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(block).toContain('@media (prefers-contrast: more)')
    expect(block).toContain('@media (forced-colors: active)')
    // 11.1 single focus ring + mobile header grid still present.
    expect(css).toContain('.ai-textarea:focus-visible { outline: none !important; }')
    expect(css).toContain('"back face title pill history new"')
  })
})
