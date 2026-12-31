// Phase 49 — Admin Ban/Deactivate are never single-tap: every entry point
// opens the shared ConfirmDialog naming the user, Cancel first/focused,
// Escape cancels, and success (toast + state + dialog close) happens only
// after the server confirms.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { MemoryRouter } from 'react-router-dom'

const h = vi.hoisted(() => ({
  toast: vi.fn(),
  moderationApi: {
    stats: vi.fn(), reports: vi.fn(), users: vi.fn(), bans: vi.fn(), audit: vi.fn(),
    deactivate: vi.fn(), reactivate: vi.fn(), ban: vi.fn(), banUser: vi.fn(),
    resolve: vi.fn(), unban: vi.fn(), setAdmin: vi.fn(), deleteUser: vi.fn(),
    eraseUser: vi.fn(), analyze: vi.fn(),
  },
  feedbackApi: { list: vi.fn(), markReviewed: vi.fn() },
}))

vi.mock('../../services/api', () => ({
  moderationApi: h.moderationApi,
  feedbackApi: h.feedbackApi,
  aiApi: { status: vi.fn().mockResolvedValue({ data: {} }) },
  configApi: { get: vi.fn().mockResolvedValue({ data: {} }) },
}))
vi.mock('../../store/toast', () => ({
  useToastStore: (sel: any) => sel({ push: h.toast }),
}))

import AdminPage from '../AdminPage'

const AMY = { id: 7, username: 'amy', email: 'amy@example.com', display_name: 'Amy', is_active: true, is_admin: false }
const BO = { id: 9, username: 'bo', email: 'bo@example.com', display_name: 'Bo', is_active: false, is_admin: false }

let host: HTMLDivElement
let root: Root

const flush = async () => { await act(async () => {}) }
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const btn = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === label) as HTMLElement
const dialog = () => host.querySelector('[role="alertdialog"]')
const dialogBtn = (label: string) =>
  Array.from(dialog()!.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === label) as HTMLElement
const escape = () => act(() => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
})
const deferred = () => {
  let resolve!: (v: any) => void
  const promise = new Promise<any>((r) => { resolve = r })
  return { promise, resolve }
}

beforeEach(async () => {
  vi.clearAllMocks()
  h.moderationApi.stats.mockResolvedValue({ success: true, data: {
    users: { total: 2, active: 1, deactivated: 1, new_7d: 0 },
    messages: { total: 0, per_day: [] }, conversations: { total: 0, groups: 0 },
    reports: { open: 1, resolved: 0, by_reason: [] },
  } })
  h.moderationApi.users.mockResolvedValue({ success: true, data: [AMY, BO] })
  h.moderationApi.bans.mockResolvedValue({ success: true, data: [] })
  h.moderationApi.reports.mockResolvedValue({ success: true, data: [{
    id: 5, target_type: 'user', reason: 'spam', status: 'open',
    reporter_username: 'rep', created_at: new Date().toISOString(),
    target: { user_id: 7, username: 'amy' }, details: '', ai_score: 90,
    ai_label: 'likely spam', ai_summary: 'spammy',
  }] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => { root.render(React.createElement(MemoryRouter, null, React.createElement(AdminPage))) })
  await flush()
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

async function gotoUsers() {
  click(btn('Users'))
  await flush()
}

describe('Phase 49 admin Ban/Deactivate confirm', () => {
  it('users list: Deactivate opens dialog naming the user, Cancel first+focused, Escape cancels, no API call', async () => {
    await gotoUsers()
    click(host.querySelector('button[aria-label="Deactivate amy"]')!)
    expect(h.moderationApi.deactivate).not.toHaveBeenCalled()
    expect(dialog()).not.toBeNull()
    expect(dialog()!.textContent).toContain('@amy')
    expect(dialog()!.textContent).toContain('amy@example.com')
    const buttons = Array.from(dialog()!.querySelectorAll('button'))
    expect(buttons[0].textContent).toContain('Cancel')
    expect(document.activeElement).toBe(buttons[0])
    escape()
    expect(dialog()).toBeNull()
    expect(h.moderationApi.deactivate).not.toHaveBeenCalled()
    expect(h.toast).not.toHaveBeenCalledWith('User deactivated', 'success')
  })

  it('success only after server: dialog stays busy, no toast/state flip until resolve', async () => {
    const d = deferred()
    h.moderationApi.deactivate.mockReturnValue(d.promise)
    await gotoUsers()
    // Via the drawer, which used to flip is_active optimistically.
    click(host.querySelector('button[aria-label="Open details for amy"]')!)
    click(btn('Deactivate'))
    expect(dialog()!.textContent).toContain('@amy')
    click(dialogBtn('Deactivate'))
    await flush()
    expect(h.moderationApi.deactivate).toHaveBeenCalledWith(7)
    expect(dialog()).not.toBeNull()
    expect(dialog()!.textContent).toContain('Working…')
    expect(h.toast).not.toHaveBeenCalledWith('User deactivated', 'success')
    // Escape mid-flight must not dismiss the pending server action.
    escape()
    expect(dialog()).not.toBeNull()
    await act(async () => { d.resolve({ success: true, data: { ...AMY, is_active: false } }) })
    await flush()
    expect(dialog()).toBeNull()
    expect(h.toast).toHaveBeenCalledWith('User deactivated', 'success')
  })

  it('server failure keeps dialog open with error, no success toast', async () => {
    h.moderationApi.ban.mockRejectedValue({ response: { data: { detail: 'Nope' } } })
    click(btn('Bans'))
    await flush()
    const input = host.querySelector('#ban-email') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'troll@example.com')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(h.moderationApi.ban).not.toHaveBeenCalled()
    expect(dialog()!.textContent).toContain('troll@example.com')
    click(dialogBtn('Ban email'))
    await flush()
    expect(h.moderationApi.ban).toHaveBeenCalledWith('troll@example.com')
    expect(dialog()).not.toBeNull()
    expect(h.toast).toHaveBeenCalledWith('Nope', 'error')
    expect(h.toast).not.toHaveBeenCalledWith(expect.stringContaining('banned'), 'success')
    escape()
    expect(dialog()).toBeNull()
    // Typed email survives cancel/failure.
    expect((host.querySelector('#ban-email') as HTMLInputElement).value).toBe('troll@example.com')
  })

  it('drawer Ban email and reports Ban/Deactivate all confirm first, naming the user', async () => {
    await gotoUsers()
    click(host.querySelector('button[aria-label="Open details for amy"]')!)
    click(btn('Ban email'))
    expect(h.moderationApi.ban).not.toHaveBeenCalled()
    expect(dialog()!.textContent).toContain('@amy')
    click(dialogBtn('Cancel'))
    expect(dialog()).toBeNull()
    expect(h.moderationApi.ban).not.toHaveBeenCalled()

    click(btn('Reports'))
    await flush()
    click(host.querySelector('button[aria-label="Ban author of report 5"]')!)
    expect(h.moderationApi.banUser).not.toHaveBeenCalled()
    expect(dialog()!.textContent).toContain('@amy')
    escape()
    expect(dialog()).toBeNull()

    click(btn('Deactivate user'))
    expect(h.moderationApi.resolve).not.toHaveBeenCalled()
    expect(dialog()!.textContent).toContain('@amy')
    escape()
    expect(h.moderationApi.resolve).not.toHaveBeenCalled()
  })

  it('Reactivate stays single-tap (benign direction unchanged)', async () => {
    h.moderationApi.reactivate.mockResolvedValue({ success: true, data: { ...BO, is_active: true } })
    await gotoUsers()
    click(host.querySelector('button[aria-label="Reactivate bo"]')!)
    await flush()
    expect(dialog()).toBeNull()
    expect(h.moderationApi.reactivate).toHaveBeenCalledWith(9)
    expect(h.toast).toHaveBeenCalledWith('User reactivated', 'success')
  })
})
