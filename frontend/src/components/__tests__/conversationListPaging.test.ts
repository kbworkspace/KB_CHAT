/**
 * ConversationList render paging (chats improve cycle, round 3).
 *
 * The store keeps the FULL conversation list (sidebar search, unread
 * totals, jump fallback, contacts all consume it), so paging happens at
 * render time only: first PAGE rows render, "Show more" reveals the next
 * page, and the active conversation is always within the rendered window
 * (deep-linked / jumped-to chats must not vanish from the sidebar).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'

vi.mock('../../services/api', () => ({
  convApi: {
    list: vi.fn(async () => ({ success: true, data: [] })),
    archive: vi.fn(async () => ({ success: true, data: {} })),
  },
  extendedApi: { mute: vi.fn(async () => ({ success: true, data: {} })) },
  settingsApi: { get: vi.fn(async () => ({ success: true, data: {} })), update: vi.fn(async () => ({ success: true, data: {} })) },
}))

vi.mock('../LockScreen', () => ({ LockScreen: () => null }))

import { ConversationList, CONVERSATION_PAGE_SIZE } from '../ConversationList'
import { useLockStore } from '../../store/lock'

function conv(id: number) {
  return {
    id,
    is_group: false,
    title: `Chat ${id}`,
    description: '',
    avatar_url: null,
    members: [],
    last_message: null,
    unread_count: 0,
    is_pinned: false,
    is_muted: false,
    is_archived: false,
    updated_at: '2026-01-01T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
  } as any
}

function convs(n: number) {
  return Array.from({ length: n }, (_, i) => conv(i + 1))
}

let host: HTMLDivElement
let root: Root

function render(list: any[], props: any = {}) {
  act(() => {
    root.render(
      React.createElement(ConversationList, {
        conversations: list,
        activeId: null,
        onSelect: () => {},
        search: '',
        onSearch: () => {},
        typingMap: {},
        currentUserId: 999,
        loading: false,
        ...props,
      }),
    )
  })
}

function items() {
  return host.querySelectorAll('.conv-item')
}

function showMoreButton() {
  return Array.from(host.querySelectorAll('button')).find((b) =>
    /show more/i.test(b.textContent || ''),
  ) as HTMLButtonElement | undefined
}

beforeEach(() => {
  localStorage.clear()
  useLockStore.setState({ lockedIds: [], chatsRevealed: false, unlocked: true, enabled: false })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('ConversationList render paging', () => {
  it('renders only the first page and offers Show more with the remaining count', () => {
    render(convs(CONVERSATION_PAGE_SIZE + 10))
    expect(items().length).toBe(CONVERSATION_PAGE_SIZE)
    expect(host.textContent).toContain('Chat 1')
    expect(host.textContent).not.toContain(`Chat ${CONVERSATION_PAGE_SIZE + 10}`)
    const btn = showMoreButton()
    expect(btn).toBeDefined()
    expect(btn!.textContent).toContain('10')
  })

  it('Show more reveals the next page and then disappears', () => {
    render(convs(CONVERSATION_PAGE_SIZE + 10))
    act(() => {
      showMoreButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(items().length).toBe(CONVERSATION_PAGE_SIZE + 10)
    expect(host.textContent).toContain(`Chat ${CONVERSATION_PAGE_SIZE + 10}`)
    expect(showMoreButton()).toBeUndefined()
  })

  it('short lists render fully with no button', () => {
    render(convs(3))
    expect(items().length).toBe(3)
    expect(showMoreButton()).toBeUndefined()
  })

  it('active conversation beyond the first page stays rendered (deep link / jump)', () => {
    const activeId = CONVERSATION_PAGE_SIZE + 5
    render(convs(CONVERSATION_PAGE_SIZE + 10), { activeId })
    expect(host.textContent).toContain(`Chat ${activeId}`)
    const active = host.querySelector('.conv-item.active')
    expect(active).not.toBeNull()
    expect(active!.textContent).toContain(`Chat ${activeId}`)
  })

  it('locked chats are excluded before paging (window counts visible rows only)', () => {
    useLockStore.setState({
      lockedIds: Array.from({ length: CONVERSATION_PAGE_SIZE + 10 }, (_, i) => i + 1),
      chatsRevealed: false,
    })
    // 60 locked + 3 unlocked: all unlocked rows render, no paging button.
    render([...convs(CONVERSATION_PAGE_SIZE + 13)])
    expect(items().length).toBe(3)
    expect(showMoreButton()).toBeUndefined()
    expect(host.textContent).toContain('Locked chats')
  })
})
