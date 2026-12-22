/** Phase 20 AI section: streaming tokens, regenerate/edit modes,
 * prompt library, follow-up chips, pin/rename, export helpers. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

vi.mock('../../services/api', () => ({
  aiApi: {
    status: vi.fn(), chatStream: vi.fn(), generateImage: vi.fn(),
    analyzeFile: vi.fn(), transcribe: vi.fn(), smartSearch: vi.fn(),
  },
  agentApi: {
    chat: vi.fn(), chatStream: vi.fn(), history: vi.fn(),
    conversations: vi.fn(), removeConversation: vi.fn(), patchConversation: vi.fn(),
  },
}))

import KBAIPage from '../../pages/KBAIPage'
import { aiApi, agentApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'
import { aiFollowUps, aiChatToMarkdown, AI_PROMPT_LIBRARY, sortAiConversations } from '../../utils/ai'
import { voiceErrorMessage, voiceInputSupported } from '../../utils/voiceInput'

let host: HTMLDivElement
let root: Root

function renderPage() {
  act(() => {
    root.render(
      React.createElement(MemoryRouter, { initialEntries: ['/ai'] },
        React.createElement(Routes, null,
          React.createElement(Route, { path: '/ai', element: React.createElement(KBAIPage) }))),
    )
  })
}

function setInput(v: string) {
  const ta = host.querySelector('textarea') as HTMLTextAreaElement
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(ta, v)
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const click = (sel: string) =>
  act(async () => {
    host.querySelector(sel)!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  if (!window.HTMLElement.prototype.scrollTo) (window.HTMLElement.prototype as any).scrollTo = vi.fn()
  ;(agentApi.history as any).mockResolvedValue({ success: false })
  ;(agentApi.conversations as any).mockResolvedValue({ success: true, data: [] })
  ;(agentApi.patchConversation as any).mockResolvedValue({ success: true, data: {} })
  ;(aiApi.status as any).mockResolvedValue({ success: true, data: { live: false } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'me', display_name: 'Me' } as any })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('phase20 helpers', () => {
  it('follow-ups adapt to length and language', () => {
    expect(aiFollowUps('short answer')).toContain('Say that in Tamil')
    expect(aiFollowUps('x'.repeat(900))).toContain('Summarize that in 3 lines')
    expect(aiFollowUps('வணக்கம் '.repeat(30))).not.toContain('Say that in Tamil')
    expect(aiFollowUps('')).toEqual([])
  })

  it('export markdown carries both sides', () => {
    const md = aiChatToMarkdown('My chat', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])
    expect(md).toContain('# My chat')
    expect(md).toContain('## You\n\nhi')
    expect(md).toContain('## Kronizen AI\n\nhello')
  })

  it('prompt library has categories and pinned sort wins', () => {
    expect(AI_PROMPT_LIBRARY.length).toBeGreaterThanOrEqual(3)
    const sorted = sortAiConversations([
      { id: 1, title: 'new', messageCount: 1, updatedAt: new Date(2000), pinned: false },
      { id: 2, title: 'pinned old', messageCount: 1, updatedAt: new Date(1000), pinned: true },
    ])
    expect(sorted[0].id).toBe(2)
  })

  it('voice errors are plain and support is feature-detected', () => {
    expect(voiceErrorMessage('not-allowed')).toContain('Microphone permission')
    expect(voiceErrorMessage('network')).toContain('connection')
    expect(typeof voiceInputSupported()).toBe('boolean')
  })
})

describe('phase20 AI page', () => {
  it('streams tokens into the answer slot and offers follow-ups', async () => {
    ;(agentApi.chatStream as any).mockImplementation(async (_m: string, _c: any, h: any) => {
      h.onConversation?.(11, 'groq')
      h.onToken?.('Hello ')
      h.onToken?.('there')
      h.onFinal?.('Hello there')
      return 'Hello there'
    })
    renderPage()
    await act(async () => {})
    setInput('hi')
    await click('button[aria-label="Send"]')
    expect(host.textContent).toContain('Hello there')
    expect(host.textContent).toContain('Explain that more simply')
    expect(host.querySelector('button[aria-label="Regenerate answer"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Edit message"]')).not.toBeNull()
  })

  it('regenerate uses backend mode without duplicating the user turn', async () => {
    ;(agentApi.chatStream as any).mockImplementation(async (_m: string, _c: any, h: any) => {
      h.onConversation?.(11, 'mock')
      h.onFinal?.('answer one')
      return 'answer one'
    })
    renderPage()
    await act(async () => {})
    setInput('question')
    await click('button[aria-label="Send"]')
    ;(agentApi.chatStream as any).mockImplementation(async (_m: string, _c: any, h: any) => {
      expect(h.mode).toBe('regenerate')
      h.onFinal?.('answer two')
      return 'answer two'
    })
    await click('button[aria-label="Regenerate answer"]')
    expect(host.textContent).toContain('answer two')
    expect(host.textContent).not.toContain('answer one')
    expect(host.textContent!.match(/question/g)).toHaveLength(1)
  })

  it('prompt library categories render in the empty state', async () => {
    renderPage()
    await act(async () => {})
    expect(host.textContent).toContain('Kronizen help')
    expect(host.textContent).toContain('Write & learn')
    expect(host.textContent).toContain('Create & search')
  })

  it('history pin toggles through the patch endpoint', async () => {
    ;(agentApi.conversations as any).mockResolvedValue({
      success: true,
      data: [{ id: 5, title: 'Old chat', message_count: 2, updated_at: new Date().toISOString(), pinned: false }],
    })
    renderPage()
    await act(async () => {})
    await click('button[aria-label="AI chat history"]')
    await act(async () => {})
    const pin = host.querySelector('button[aria-label="Pin chat Old chat"]')
    expect(pin).not.toBeNull()
    await act(async () => pin!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(agentApi.patchConversation).toHaveBeenCalledWith(5, { pinned: true })
  })
})
