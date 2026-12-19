// Phase 8.3: hover actions must never shift/clip bubble text, and Calls
// refresh/reopen must not announce loading over painted history.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const historyMock = vi.hoisted(() => vi.fn())
vi.mock('../../services/api', () => ({
  usersApi: { search: vi.fn() },
  msgApi: { list: vi.fn(), viewOnce: vi.fn() },
  convApi: { list: vi.fn() },
  callsApi: { history: historyMock },
}))
vi.mock('../../services/websocket', () => ({
  default: { markRead: vi.fn(), on: vi.fn(() => vi.fn()) },
}))

import { MessageBubble } from '../MessageBubble'
import { CallsPanel } from '../CallsPanel'
import { useAuthStore } from '../../store/auth'
import { useChatStore } from '../../store/chat'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

let host: HTMLDivElement
let root: Root

function renderBubble(isOwn: boolean, content: string) {
  act(() => {
    root.render(
      React.createElement(MessageBubble, {
        msg: {
          id: isOwn ? 2 : 1, conversation_id: 9, sender_id: isOwn ? 1 : 7,
          sender_username: isOwn ? 'me' : 'kishore',
          sender_display_name: isOwn ? 'Me' : 'Kishore',
          content, message_type: 'text', created_at: new Date().toISOString(),
          attachments: [], reactions: [], status: 'read',
        },
        isOwn, isGroup: false, showAvatar: false,
        onReply: () => {}, onEdit: () => {}, onDelete: () => {}, onReact: () => {},
        onCopy: () => {}, onForward: () => {}, onSave: () => {}, onSelect: () => {},
        onReport: () => {}, onPin: () => {}, onAIAction: () => {}, onMobileMore: () => {},
        gameMsgs: [],
      } as any),
    )
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 1, username: 'me', display_name: 'Me' } as any, token: 'tok', initialized: true } as any)
  useChatStore.setState({ conversations: [] } as any)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 8.3 message hover actions', () => {
  it.each([
    [false, 'How are you'],
    [true, 'Fine'],
  ])('own=%s: trigger lives in a reserved gutter outside the bubble, no translate clipping', (isOwn, content) => {
    renderBubble(isOwn as boolean, content as string)
    const bubble = host.querySelector('.msg-text') as HTMLElement
    const gutter = host.querySelector('.msg-action-gutter') as HTMLElement
    const more = host.querySelector('button[aria-label="More message actions"]') as HTMLElement
    expect(bubble.textContent).toContain(content)
    expect(gutter).not.toBeNull()
    expect(gutter.className).toContain('w-[52px]')
    expect(gutter.className).toContain('shrink-0')
    expect(gutter.contains(more)).toBe(true)
    // The old bug: toolbar translated outside an overflow-hidden bubble, so
    // focusing it scroll-shifted the row and clipped the first letters.
    expect(bubble.contains(more)).toBe(false)
    expect(host.innerHTML).not.toContain('translate-x-full')
    expect(host.innerHTML).not.toContain('-translate-x-full')
    const row = host.querySelector('.msg-enter') as HTMLElement
    expect(row.className).toContain('overflow-x-clip')
    expect(row.className).not.toContain('overflow-hidden')
  })

  it('own menu keeps Edit/Delete after removing quick hover buttons', () => {
    renderBubble(true, 'Fine')
    const more = host.querySelector('button[aria-label="More message actions"]') as HTMLElement
    act(() => more.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    const labels = Array.from(document.querySelectorAll('[role="menu"] button')).map((b) => (b.textContent || '').trim())
    expect(labels).toContain('Reply')
    expect(labels).toContain('Edit')
    expect(labels).toContain('Delete')
  })

  it('focus restore and swipe reset contracts are wired', () => {
    const bubble = read('src/components/MessageBubble.tsx')
    expect(bubble).toContain('focus({ preventScroll: true })')
    expect(bubble).toContain('onTouchCancel')
    expect(bubble).toContain('onMouseLeave')
    expect(bubble).toContain('motion-reduce:transition-none')
    expect(bubble).not.toContain('translate-x-full')
  })
})

describe('Phase 8.3 Calls loading', () => {
  const callRow = {
    id: 10, caller_id: 7, callee_id: 1, caller_display: 'Kishore',
    caller_username: 'kishore', call_type: 'voice', status: 'missed',
    started_at: new Date().toISOString(), duration_seconds: 0, conversation_id: 44,
  }

  it('initial load announces loading; reopen refreshes silently over painted history', async () => {
    let resolveFirst: (v: any) => void = () => {}
    historyMock.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r }))
    act(() => {
      root.render(React.createElement(CallsPanel, { onClose: vi.fn(), onCallBack: vi.fn() }))
    })
    // Nothing known yet: accessible skeleton + aria-busy.
    expect(host.querySelector('[aria-label="Loading calls"]')).not.toBeNull()
    expect(host.querySelector('section')?.getAttribute('aria-busy')).toBe('true')

    await act(async () => { resolveFirst({ success: true, data: [callRow] }) })
    expect(host.textContent).toContain('Kishore')
    expect(host.querySelector('[aria-label="Loading calls"]')).toBeNull()
    expect(host.querySelector('section')?.getAttribute('aria-busy')).toBe('false')

    // Close + reopen while the refresh is still in flight: history stays
    // painted, no skeleton/status, not busy.
    act(() => root.unmount())
    root = createRoot(host)
    historyMock.mockImplementationOnce(() => new Promise(() => {}))
    act(() => {
      root.render(React.createElement(CallsPanel, { onClose: vi.fn(), onCallBack: vi.fn() }))
    })
    expect(host.textContent).toContain('Kishore')
    expect(host.querySelector('[aria-label="Loading calls"]')).toBeNull()
    expect(host.querySelector('section')?.getAttribute('aria-busy')).toBe('false')
  })
})
