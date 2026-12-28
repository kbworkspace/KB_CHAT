/**
 * Phase 40 frontend: Kron Agent section polish.
 * Slim BrandLogo header, capability home, quick/suggestion chips,
 * EN/TA/HI voice input, polished cards, Escape layering, hint spacing.
 * Phase 39 behaviour (plan → confirm/cancel/clarify/result/undo/log,
 * code search, streaming) must keep working — exercised, not assumed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
  agentApi: {
    chat: vi.fn(), chatStream: vi.fn(), history: vi.fn(),
    retrieve: vi.fn(), index: vi.fn(), indexStatus: vi.fn(),
    planAction: vi.fn(), executeAction: vi.fn(), undoAction: vi.fn(), actionLog: vi.fn(),
  },
}))

import {
  AgentPanel, AGENT_QUICK_ACTIONS, AGENT_SUGGESTION_CHIPS, AGENT_CAPABILITIES, spaceHandle,
} from '../AgentPanel'
import { agentApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'

const panelSrc = readFileSync(join(__dirname, '..', 'AgentPanel.tsx'), 'utf8')
const css = readFileSync(join(__dirname, '..', 'phase40.css'), 'utf8')

let host: HTMLDivElement
let root: Root

function renderPanel() {
  act(() => { root.render(React.createElement(AgentPanel, { onClose: () => {} })) })
}
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
async function clickAsync(el: Element) {
  await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
function buttonByText(text: string) {
  return [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))
}
function setTextarea(v: string) {
  const ta = host.querySelector('textarea') as HTMLTextAreaElement
  act(() => {
    ta.focus()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, v)
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return ta
}

class FakeRecognition {
  static last: FakeRecognition | null = null
  lang = ''
  interimResults = false
  continuous = false
  maxAlternatives = 1
  onresult: any = null
  onerror: any = null
  onend: any = null
  constructor() { FakeRecognition.last = this }
  start() {}
  stop() { this.onend?.() }
  emit(text: string) {
    const r: any = [{ transcript: text }]
    r.isFinal = true
    this.onresult?.({ results: [r] })
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  FakeRecognition.last = null
  delete (window as any).SpeechRecognition
  delete (window as any).webkitSpeechRecognition
  if (!window.HTMLElement.prototype.scrollTo) {
    (window.HTMLElement.prototype as any).scrollTo = vi.fn()
  }
  ;(agentApi.planAction as any).mockResolvedValue({ success: true, data: { kind: 'answer', answer: 'Done that.' } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'me', display_name: 'Me' } as any })
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
  delete (window as any).SpeechRecognition
})

describe('Phase 40 constants', () => {
  it('quick actions are the exact backend phrases', () => {
    expect([...AGENT_QUICK_ACTIONS]).toEqual(['Summarize today', 'Unread digest', 'Find media', 'Draft a reply'])
  })
  it('suggestion chips mix Tanglish and English', () => {
    expect(AGENT_SUGGESTION_CHIPS).toContain('Kb group ku hi anuppu')
    expect(AGENT_SUGGESTION_CHIPS).toContain('Indha chat summarize pannu')
    expect(AGENT_SUGGESTION_CHIPS).toContain('Send hi to Kb')
  })
  it('capability home is Do/Search/Create/Organize with examples', () => {
    expect(AGENT_CAPABILITIES.map(c => c.title)).toEqual(['Do', 'Search', 'Create', 'Organize'])
    for (const cap of AGENT_CAPABILITIES) expect(cap.examples.length).toBeGreaterThanOrEqual(2)
  })
  it('name/@handle spacing', () => {
    expect(spaceHandle('Kb@kb')).toBe('Kb @kb')
    expect(spaceHandle('Kb @kb')).toBe('Kb @kb')
    expect(spaceHandle('mail me@example.com')).toBe('mail me@example.com')
  })
})

describe('Phase 40 header + capability home (rendered)', () => {
  it('slim header: origami bird, Kron Agent, live status, old aria name kept', async () => {
    renderPanel()
    await act(async () => {})
    expect(host.querySelector('h2')?.textContent).toBe('Kron Agent')
    expect(host.querySelector('.kz40-header .brand-logo svg')).not.toBeNull()
    expect(host.querySelector('.kz40-head-status')?.textContent).toContain('Ready')
    // Phase 11.5 contract: old name survives for assistive tech.
    expect(host.querySelector('.kz40-header')?.getAttribute('aria-label')).toBe('Kronizen Assistant')
    expect(host.querySelector('.kz40-header .sr-only[role="status"]')).not.toBeNull()
  })

  it('empty home: quick actions, capability cards, Tamil+English chips, visible hint', async () => {
    renderPanel()
    await act(async () => {})
    for (const q of AGENT_QUICK_ACTIONS) expect(buttonByText(q)).toBeTruthy()
    for (const title of ['Do', 'Search', 'Create', 'Organize']) {
      expect(host.querySelector(`section[aria-label="${title}"]`)).not.toBeNull()
    }
    expect(buttonByText('Kb group ku hi anuppu')).toBeTruthy()
    expect(buttonByText('Indha chat summarize pannu')).toBeTruthy()
    // Visible hint, correctly spaced and grouped.
    expect(host.querySelector('.kz40-hint')?.textContent).toContain('Limit 4,000 characters')
    expect(host.querySelector('#agent-composer-hint')?.textContent).toContain('Limit 4,000 characters')
  })

  it('quick action chip sends its exact phrase to the planner', async () => {
    renderPanel()
    await act(async () => {})
    await clickAsync(buttonByText('Unread digest')!)
    const call = (agentApi.planAction as any).mock.calls[0]
    expect(call[0]).toBe('Unread digest')
    expect(call[3]).toBeInstanceOf(AbortSignal)
    expect(host.textContent).toContain('Done that.')
  })
})

describe('Phase 40 voice input', () => {
  it('mic appends transcript to existing input; lang cycles EN → Tamil → Hindi', async () => {
    ;(window as any).SpeechRecognition = FakeRecognition
    renderPanel()
    await act(async () => {})
    const langBtn = () => host.querySelector('button.kz40-voice-lang')!
    expect(langBtn().textContent).toBe('EN')
    click(langBtn())
    expect(langBtn().textContent).toBe('தமிழ்')
    expect(langBtn().getAttribute('aria-label')).toContain('Tamil')
    click(langBtn())
    expect(langBtn().textContent).toBe('हिन्दी')
    click(langBtn())
    expect(langBtn().textContent).toBe('EN')

    const ta = setTextarea('Hello')
    click(host.querySelector('button[aria-label="Voice input"]')!)
    expect(host.textContent).toContain('Listening in English')
    expect(host.querySelector('button[aria-label="Stop voice input"]')).not.toBeNull()
    act(() => { FakeRecognition.last!.emit('Kb ku hi anuppu') })
    expect(ta.value).toBe('Hello Kb ku hi anuppu')
    click(host.querySelector('button[aria-label="Stop voice input"]')!)
    expect(host.textContent).not.toContain('Listening in English')
  })

  it('plain error when mic permission is denied; no mic button when unsupported', async () => {
    renderPanel()
    await act(async () => {})
    expect(host.querySelector('button[aria-label="Voice input"]')).toBeNull()
    act(() => { root.unmount() })
    ;(window as any).SpeechRecognition = FakeRecognition
    root = createRoot(host)
    renderPanel()
    await act(async () => {})
    click(host.querySelector('button[aria-label="Voice input"]')!)
    act(() => { FakeRecognition.last!.onerror({ error: 'not-allowed' }) })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Microphone permission was denied')
  })
})

describe('Phase 40 cards, error, Escape layering', () => {
  it('confirm gate holds, result card has icon + spaced handle + undo', async () => {
    ;(agentApi.planAction as any).mockResolvedValue({
      success: true,
      data: {
        kind: 'action',
        action: { type: 'send_message', title: 'Message Kb@kb', summary: 'Send “hi” to Kb@kb', requires_confirmation: true },
      },
    })
    ;(agentApi.executeAction as any).mockResolvedValue({
      success: true, data: { ok: true, message: 'Sent to Kb@kb', undo: { type: 'delete', label: 'Undo' } },
    })
    ;(agentApi.undoAction as any).mockResolvedValue({ success: true, data: { ok: true, message: 'Undone.' } })
    renderPanel()
    await act(async () => {})
    await clickAsync(buttonByText('Send hi to Kb')!)
    expect(host.textContent).toContain('Message Kb @kb')
    expect(agentApi.executeAction).not.toHaveBeenCalled()
    await clickAsync(buttonByText('Confirm')!)
    expect(agentApi.executeAction).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.kz40-result-icon')).not.toBeNull()
    expect(host.textContent).toContain('Sent to Kb @kb')
    await clickAsync(buttonByText('Undo')!)
    expect(agentApi.undoAction).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('Undone.')
  })

  it('error card offers Retry and retrying re-sends', async () => {
    ;(agentApi.planAction as any).mockRejectedValue(new Error('down'))
    ;(agentApi.chatStream as any).mockRejectedValue(new Error('down'))
    ;(agentApi.chat as any).mockRejectedValue({ code: 'ERR_NETWORK' })
    renderPanel()
    await act(async () => {})
    setTextarea('hello?')
    await clickAsync(host.querySelector('button[aria-label="Send message"]')!)
    const retry = host.querySelector('.kz40-error button[aria-label="Retry"]')
    expect(retry).not.toBeNull()
    expect(retry!.textContent).toContain('Retry')
    const calls = (agentApi.planAction as any).mock.calls.length
    await clickAsync(retry!)
    expect((agentApi.planAction as any).mock.calls.length).toBeGreaterThan(calls)
  })

  it('Escape closes the action log layer first, panel stays', async () => {
    ;(agentApi.actionLog as any).mockResolvedValue({
      success: true,
      data: [{ id: 1, title: 'Message Kb@kb', message: 'Sent', ok: true, created_at: new Date().toISOString() }],
    })
    renderPanel()
    await act(async () => {})
    await clickAsync(host.querySelector('button[aria-label="Toggle agent action log"]')!)
    expect(host.querySelector('.kz40-timeline')).not.toBeNull()
    expect(host.textContent).toContain('Message Kb @kb')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('.kz40-timeline')).toBeNull()
    expect(host.querySelector('h2')?.textContent).toBe('Kron Agent')
  })
})

describe('Phase 40 source + CSS contract', () => {
  it('wiring: css imported, BrandLogo, voice util, escape layers, typing dots', () => {
    expect(panelSrc).toContain("import './phase40.css'")
    expect(panelSrc).toContain("import { BrandLogo } from './BrandLogo'")
    expect(panelSrc).toContain('<BrandLogo size={34} />')
    expect(panelSrc).toContain("from '../utils/voiceInput'")
    expect(panelSrc).toContain('startVoiceInput({')
    expect(panelSrc).toContain('useEscapeKey(')
    expect(panelSrc).toContain('kz40-typing')
    expect(panelSrc).toContain('aria-label="Retry"')
    // Phase 39 paths untouched
    expect(panelSrc).toContain('agentApi.planAction(')
    expect(panelSrc).toContain('agentApi.chatStream(')
    expect(panelSrc).toContain('agentApi.actionLog()')
    expect(panelSrc).toContain("plan.kind === 'clarify'")
  })

  it('css: 44px targets, flex min-height 0, safe-area, theme vars, reduced motion', () => {
    expect(css).toContain('min-height: 44px')
    expect(css).toContain('min-height: 0')
    expect(css).toContain('env(safe-area-inset-bottom')
    expect(css).toContain('100dvh')
    expect(css).toContain('background: var(--bg-primary)')
    expect(css).toContain('color: var(--text-primary)')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).not.toContain('linear-gradient')
  })
})
