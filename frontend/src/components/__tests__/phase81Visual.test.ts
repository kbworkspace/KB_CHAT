import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const historyMock = vi.hoisted(() => vi.fn())
vi.mock('../../services/api', () => ({
  callsApi: { history: historyMock },
}))

import { CallsPanel } from '../CallsPanel'
import { useAuthStore } from '../../store/auth'
import { useChatStore } from '../../store/chat'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

let host: HTMLDivElement
let root: Root

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 1, username: 'me', display_name: 'Me' } as any, token: 'tok', initialized: true } as any)
  useChatStore.setState({
    conversations: [
      {
        id: 44,
        is_group: false,
        members: [
          { user_id: 1, display_name: 'Me', username: 'me' },
          { user_id: 7, display_name: 'Kishore', username: 'kishore' },
        ],
      },
    ],
  } as any)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 8.1 Calls visual fixes', () => {
  it('picker search has no contradictory empty state and Escape stays in Calls', async () => {
    historyMock.mockResolvedValue({ success: true, data: [] })
    await act(async () => {
      root.render(React.createElement(CallsPanel, { onClose: vi.fn(), onCallBack: vi.fn() }))
    })
    expect(host.querySelector('[aria-label="Loading calls"]')).toBeNull()
    expect(host.querySelector('section')?.getAttribute('aria-busy')).toBe('false')

    const newCall = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New call')) as HTMLButtonElement
    act(() => newCall.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    const search = host.querySelector('input[type="search"]') as HTMLInputElement
    expect(search.placeholder).toBe('Search calls and people')
    expect(search.getAttribute('aria-label')).toBe('Search calls and people')
    setInputValue(search, 'Kishore')
    expect(host.textContent).toContain('Kishore')
    expect(host.textContent).not.toContain('No matching calls')

    const shellEscape = vi.fn()
    window.addEventListener('keydown', shellEscape)
    try {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(host.textContent).not.toContain('People you chat with')
      expect(host.querySelector('#calls-title')?.textContent).toBe('Calls')
      expect(shellEscape).not.toHaveBeenCalled()
      await act(async () => {
        await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame))
      })
      expect(document.activeElement).toBe(newCall)
    } finally {
      window.removeEventListener('keydown', shellEscape)
    }
  })

  it('stale-load and stale-chunk safeguards are wired', () => {
    const panel = read('src/components/CallsPanel.tsx')
    const index = read('index.html')
    const sw = read('public/app-sw.js')
    const pwa = read('src/utils/pwa.ts')
    expect(panel).toContain('loadSequenceRef')
    expect(panel).toContain('aria-busy={initialLoading}')
    expect(index).toContain('kryzen:chunk-recovery-at')
    expect(index).toContain('Kronizen was updated')
    expect(sw).toContain("kryzen-shell-v2")
    expect(sw).toContain('hasExpectedCodeType')
    expect(pwa).toContain("updateViaCache: 'none'")
  })
})
