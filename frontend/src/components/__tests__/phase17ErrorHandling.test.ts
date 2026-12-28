/**
 * Phase 17 (frontend error-handling slice): silent failures must surface
 * honest error UI / toasts instead of fake empty states or fake success.
 * Behavioral tests cover the small panels; source assertions pin the
 * large files (ChatView/ChatPage/ChatSidebar/...) where a full render
 * needs the whole app shell.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

vi.mock('../../services/api', () => ({
  eventApi: { list: vi.fn(), create: vi.fn(), respond: vi.fn() },
  scheduledApi: { list: vi.fn(), create: vi.fn(), update: vi.fn(), cancel: vi.fn() },
  stickerApi: { packs: vi.fn(), recent: vi.fn(), use: vi.fn(), createPack: vi.fn(), addSticker: vi.fn() },
  aiApi: { generateImage: vi.fn() },
  usersApi: { search: vi.fn() },
  insightsApi: { chat: vi.fn() },
}))

import EventPanel from '../EventPanel'
import ScheduleMessage from '../ScheduleMessage'
import StickerPicker from '../StickerPicker'
import { UserSearch } from '../UserSearch'
import ChatInsights from '../ChatInsights'
import { eventApi, scheduledApi, stickerApi, usersApi, insightsApi } from '../../services/api'
import { useToastStore } from '../../store/toast'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  useToastStore.setState({ toasts: [] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function render(el: React.ReactElement) {
  await act(async () => { root.render(el) })
}

function buttonByText(text: string): HTMLButtonElement {
  const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
  if (!btn) throw new Error(`button "${text}" not found in: ${host.textContent}`)
  return btn as HTMLButtonElement
}

async function click(el: HTMLElement) {
  await act(async () => { el.click() })
}

describe('EventPanel error handling', () => {
  it('load failure shows error + Retry (not "No events yet"), retry recovers', async () => {
    ;(eventApi.list as any).mockRejectedValueOnce(new Error('down'))
    await render(React.createElement(EventPanel, { convId: 1, userId: 7 }))
    expect(host.textContent).toContain('Could not load events')
    expect(host.textContent).not.toContain('No events yet')
    ;(eventApi.list as any).mockResolvedValueOnce({ success: true, data: [] })
    await click(buttonByText('Retry'))
    expect(host.textContent).toContain('No events yet')
  })

  it('create failure toasts an error and keeps the form open', async () => {
    ;(eventApi.list as any).mockResolvedValue({ success: true, data: [] })
    ;(eventApi.create as any).mockRejectedValue(new Error('down'))
    await render(React.createElement(EventPanel, { convId: 1, userId: 7 }))
    await click(buttonByText('+ New'))
    const input = host.querySelector('input[aria-label="Event title"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'Party')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(buttonByText('Create'))
    expect(useToastStore.getState().toasts.some((t) => t.type === 'error' && /create the event/i.test(t.message))).toBe(true)
    expect(host.querySelector('input[aria-label="Event title"]')).not.toBeNull()
  })

  it('respond failure toasts an error', async () => {
    ;(eventApi.list as any).mockResolvedValue({
      success: true,
      data: [{ id: 3, title: 'Meet', creator_name: 'A', going_count: 0, maybe_count: 0, cant_go_count: 0, going: [], maybe: [], cant_go: [] }],
    })
    ;(eventApi.respond as any).mockRejectedValue(new Error('down'))
    await render(React.createElement(EventPanel, { convId: 1, userId: 7 }))
    await click(buttonByText('Going'))
    expect(useToastStore.getState().toasts.some((t) => t.type === 'error' && /response/i.test(t.message))).toBe(true)
  })
})

describe('ScheduleMessage error handling', () => {
  it('load failure shows error + Retry, cancel failure toasts', async () => {
    ;(scheduledApi.list as any).mockRejectedValueOnce(new Error('down'))
    await render(React.createElement(ScheduleMessage, { convId: 1 }))
    expect(host.textContent).toContain('Could not load scheduled messages')
    expect(host.textContent).not.toContain('No scheduled messages')
    ;(scheduledApi.list as any).mockResolvedValue({
      success: true,
      data: [{ id: 5, content: 'hi later', scheduled_at: new Date().toISOString(), sent: false }],
    })
    await click(buttonByText('Retry'))
    expect(host.textContent).toContain('hi later')
    ;(scheduledApi.cancel as any).mockRejectedValue(new Error('down'))
    await click(buttonByText('Cancel'))
    // Phase 30: cancel asks first (shared ConfirmDialog naming the item)
    expect(host.textContent).toContain('Cancel this scheduled message?')
    await click(buttonByText('Cancel message'))
    expect(useToastStore.getState().toasts.some((t) => t.type === 'error' && /cancel/i.test(t.message))).toBe(true)
  })
})

describe('StickerPicker error handling', () => {
  it('failure shows error + Retry instead of "No stickers"; retry can reach empty state', async () => {
    ;(stickerApi.packs as any).mockRejectedValue(new Error('down'))
    ;(stickerApi.recent as any).mockRejectedValue(new Error('down'))
    await render(React.createElement(StickerPicker, { onSelect: vi.fn() }))
    expect(host.textContent).toContain('Could not load stickers')
    expect(host.textContent).not.toContain('No stickers')
    ;(stickerApi.packs as any).mockResolvedValue({ success: true, data: [] })
    ;(stickerApi.recent as any).mockResolvedValue({ success: true, data: [] })
    await click(buttonByText('Retry'))
    expect(host.textContent).toContain('No stickers')
  })
})

describe('UserSearch error handling', () => {
  it('search failure shows error + Retry (not "No users found"), input is labelled', async () => {
    vi.useFakeTimers()
    ;(usersApi.search as any).mockRejectedValue(new Error('down'))
    await render(React.createElement(UserSearch, { onSelect: vi.fn() }))
    const input = host.querySelector('input[aria-label="Search users by username or name"]') as HTMLInputElement
    expect(input).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'krish')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { vi.advanceTimersByTime(400) })
    await act(async () => {})
    expect(host.textContent).toContain('Search failed')
    expect(host.textContent).not.toContain('No users found')
    expect(buttonByText('Retry')).toBeTruthy()
  })
})

describe('ChatInsights error vs empty', () => {
  it('failure shows error + Retry; empty success is a different message', async () => {
    ;(insightsApi.chat as any).mockRejectedValueOnce(new Error('down'))
    await render(React.createElement(ChatInsights, { convId: 1 }))
    expect(host.textContent).toContain('Could not load insights')
    ;(insightsApi.chat as any).mockResolvedValueOnce({ success: true, data: null })
    await click(buttonByText('Retry'))
    expect(host.textContent).toContain('No insights yet')
    expect(host.textContent).not.toContain('Could not load insights')
  })
})

describe('Phase 17 source pins for large files', () => {
  it('PollPanel: catches, error state, labelled 44px header, labelled inputs, ConfirmDialog', () => {
    const src = read('src/components/PollPanel.tsx')
    expect(src).toContain('Could not load polls')
    expect(src).toContain("toast('Vote failed")
    // Phase 27.1: server detail wins, honest fallback kept.
    expect(src).toContain("'Could not create the poll — try again.'")
    expect(src).toContain("toast('Could not delete the poll")
    expect(src).toContain('aria-label="Create poll"')
    expect(src).toContain('aria-label="Close polls"')
    expect(src).toContain('min-w-[44px] min-h-[44px]')
    expect(src).toContain('aria-label="Poll question"')
    expect(src).toContain('aria-label={`Poll option ${i + 1}`}')
    expect(src).toContain('<ConfirmDialog')
    expect(src).not.toMatch(/\bconfirm\(/)
  })

  it('ChatView: poll/event failures toast, confirms use ConfirmDialog', () => {
    const src = read('src/components/ChatView.tsx')
    expect(src).toContain("toast('Vote failed")
    expect(src).toContain("toast('Could not close the poll")
    expect(src).toContain("toast('Could not delete the poll")
    expect(src).toContain("toast('Could not save your response")
    expect(src).toContain('<ConfirmDialog')
    expect(src).not.toMatch(/\bconfirm\(/)
  })

  it('ChatSidebar: pin/archive propagate, start-chat/create-group toast (no console.error)', () => {
    const src = read('src/components/ChatSidebar.tsx')
    expect(src).toContain('await convApi.pin(id)\n    await fetchConversations()')
    expect(src).toContain('await convApi.archive(id)\n    await fetchConversations()')
    expect(src).toContain("toast('Could not start the chat")
    // Phase 39: create-group error toast lives in the NewChatSheet.
    expect(read('src/components/NewChatSheet.tsx')).toContain("toast('Could not create the group")
    expect(src).not.toContain('console.error')
  })

  it('ChatPage copy: clipboard awaited, success toast only after, error toast on failure', () => {
    const src = read('src/pages/ChatPage.tsx')
    const copyLine = src.split('\n').find((l) => l.includes('label="Copy"')) || ''
    expect(copyLine).toContain('await navigator.clipboard.writeText(text)')
    expect(copyLine.indexOf('await navigator.clipboard')).toBeLessThan(copyLine.indexOf("toast('Copied'"))
    expect(copyLine).toContain("toast('Copy failed")
  })

  it('Leaderboard/Predictions error vs empty; GroupPanel mute toast + kronizen filenames', () => {
    expect(read('src/components/Leaderboard.tsx')).toContain('Could not load the leaderboard')
    const pred = read('src/components/PredictionsPanel.tsx')
    expect(pred).toContain('Could not load predictions')
    expect(pred).toContain('Could not load standings')
    expect(pred).toContain('<ConfirmDialog')
    expect(pred).not.toMatch(/\bconfirm\(/)
    const group = read('src/components/GroupPanel.tsx')
    // Phase 28: timed-mute chips live in chatInfoBits; failures surface
    // through GroupPanel's status line via onError, never silently.
    expect(read('src/components/chatInfoBits.tsx')).toContain('Could not change mute')
    expect(group).toContain('onError={setMsg}')
    expect(group).toContain('kronizen-${conversation.id}.txt')
    expect(group).toContain('kronizen-${conversation.id}.json')
    expect(group).not.toContain('kbchat_')
  })

  it('Highlights adder error + ConfirmDialog; Broadcast/LockScreen ConfirmDialog, no native confirm', () => {
    const hl = read('src/components/HighlightsPanel.tsx')
    expect(hl).toContain('Could not load your statuses')
    expect(hl).toContain('could not refresh')
    expect(hl).toContain('<ConfirmDialog')
    expect(hl).not.toMatch(/\bconfirm\(/)
    for (const file of ['src/components/BroadcastPanel.tsx', 'src/components/LockScreen.tsx']) {
      const src = read(file)
      expect(src, file).toContain('<ConfirmDialog')
      expect(src, file).not.toMatch(/\bconfirm\(/)
    }
  })

  it('LoginPage branding: Kronizen AI, no KB AI', () => {
    const src = read('src/pages/LoginPage.tsx')
    expect(src).toContain('Kronizen AI')
    expect(src).not.toContain('KB AI')
  })
})
