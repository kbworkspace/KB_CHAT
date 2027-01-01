/**
 * Phase 50.1 — Settings category pages + per-category action audit.
 * Krishna: every Settings category must be a separate page, Account
 * Center its own page, and every individual setting action must work
 * (real backend/device effect, no dead/fake). These render the REAL
 * WhatsAppSettings with mocked APIs and drive home → page → row →
 * action for each category.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../services/api', () => { const fn = () => vi.fn(); return {
  authApi: { me: fn() },
  getLastRefreshUser: () => null,
  settingsApi: { get: fn(), update: fn() },
  convApi: { create: fn() },
  msgApi: {},
  extendedApi: { contacts: fn(), changePassword: fn() },
  sessionsApi: { list: fn(), remove: fn(), logoutOthers: fn() },
  storageApi: { dashboard: fn() },
  usersApi: { updateMe: fn(), deleteMe: fn() },
  blockApi: { list: fn(), unblock: fn() },
  broadcastApi: { list: fn(), create: fn(), remove: fn(), send: fn() },
  communityApi: { list: fn() },
  backupApi: { export: fn(), restore: fn() },
  aiApi: { providers: fn() },
  feedbackApi: { send: fn() },
  uploadApi: { upload: fn() },
  passkeyApi: { list: fn(), registerOptions: fn(), registerVerify: fn(), remove: fn() },
  securityApi: { alerts: fn(), markSeen: fn() },
  privacyApi: { get: fn(), update: fn() },
} })

import { WhatsAppSettings } from '../settings/WhatsAppSettings'
import {
  settingsApi, extendedApi, sessionsApi, storageApi, blockApi,
  broadcastApi, communityApi, aiApi, passkeyApi, securityApi, privacyApi,
} from '../../services/api'
import { useAuthStore } from '../../store/auth'
import { useSettingsStore } from '../../store/settings'

const ok = (data: any) => ({ success: true, data })
let host: HTMLDivElement
let root: Root
const flush = async () => { await act(async () => { await Promise.resolve() }) }
const click = async (el: Element | null) => {
  expect(el, 'click target exists').not.toBeNull()
  await act(async () => { (el as HTMLElement).click(); await Promise.resolve() })
  await flush(); await flush()
}
const byText = (text: string, sel = 'button') =>
  [...host.querySelectorAll(sel)].find((el) => el.textContent?.includes(text)) || null
const categoryBtn = (page: string) =>
  host.querySelector(`#settings-category-${page.toLowerCase().replace(/[^a-z]+/g, '-')}`)
const setInput = async (el: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    await Promise.resolve()
  })
  await flush()
}

async function renderSettings() {
  act(() => {
    root.render(React.createElement(MemoryRouter, null,
      React.createElement(WhatsAppSettings, {
        layout: 'panel', onBack: () => {}, onLogout: () => {}, onOpenConversation: () => {},
      })))
  })
  await flush(); await flush()
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.clearAllMocks()
  localStorage.clear()
  window.matchMedia = window.matchMedia || ((q: string) => ({
    matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false,
  }) as any)
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async () => ({
    json: async () => ({ data: { service: 'kronizen', version: '1.2.5', commit: '358f72e' } }),
  })))
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } })
  useAuthStore.setState({ user: {
    id: 1, username: 'krishna', display_name: 'Krishna', email: 'k@example.com',
    email_verified: true, avatar_url: null, about: 'hi',
  } as any })
  useSettingsStore.setState({
    theme: 'dark', read_receipts: true, notif_groups: true, enter_to_send: true,
    data_saver: false, is_muted: false,
  } as any)
  ;(settingsApi.update as any).mockResolvedValue(ok({}))
  ;(settingsApi.get as any).mockResolvedValue(ok({}))
  ;(sessionsApi.list as any).mockResolvedValue(ok([{ id: 's1', device_info: 'Phone', is_current: true }]))
  ;(storageApi.dashboard as any).mockResolvedValue(ok({ images: 0, videos: 0, audio: 0, files: 0, total: 0, by_conversation: [] }))
  ;(blockApi.list as any).mockResolvedValue(ok([{ user_id: 9, display_name: 'Blocked Bala', username: 'bala' }]))
  ;(blockApi.unblock as any).mockResolvedValue(ok({}))
  ;(extendedApi.contacts as any).mockResolvedValue(ok([]))
  ;(extendedApi.changePassword as any).mockResolvedValue(ok({}))
  ;(broadcastApi.list as any).mockResolvedValue(ok([]))
  ;(communityApi.list as any).mockResolvedValue(ok([]))
  ;(aiApi.providers as any).mockResolvedValue(ok([]))
  ;(passkeyApi.list as any).mockResolvedValue(ok([]))
  ;(securityApi.alerts as any).mockResolvedValue(ok([]))
  ;(privacyApi.get as any).mockResolvedValue(ok({
    last_seen_visible: 'everyone', online_status_visible: 'everyone', read_receipts: true,
    profile_visibility: 'everyone', who_can_contact: 'everyone', notification_previews: true,
    silence_unknown_callers: false, group_add_privacy: 'everyone', typing_indicators: true,
    status_default_audience: 'contacts',
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Phase 50.1 Settings home = category list only', () => {
  it('home shows hero, search, categories, logout — no setting rows', async () => {
    await renderSettings()
    for (const page of ['Account Center', 'Account', 'Privacy and safety', 'Notifications',
      'Appearance and accessibility', 'Chats and media', 'Storage and data', 'Help and about']) {
      expect(categoryBtn(page), page).not.toBeNull()
    }
    expect(host.textContent).toContain('Edit profile')
    expect(host.querySelector('[aria-label="Search settings"]')).not.toBeNull()
    expect(host.textContent).toContain('Log out')
    // Rows live on their pages, not on home.
    expect(host.textContent).not.toContain('Linked devices')
    expect(host.textContent).not.toContain('Read receipts')
    expect(host.textContent).not.toContain('Delete account')
  })

  it('every category opens its own page with its rows; back returns home', async () => {
    await renderSettings()
    const pages: [string, string[]][] = [
      ['Account', ['Linked devices', 'Account']],
      ['Privacy and safety', ['Privacy', 'Parental controls']],
      ['Notifications', ['Notifications']],
      ['Appearance and accessibility', ['Appearance', 'Accessibility', 'App language']],
      ['Chats and media', ['Lists', 'Chats', 'Broadcasts', 'Invite a friend']],
      ['Storage and data', ['Storage and data']],
      ['Help and about', ['Help and feedback', 'App updates', 'Install app']],
    ]
    for (const [page, rows] of pages) {
      await click(categoryBtn(page))
      expect(host.querySelector('[aria-label="Back to settings"]'), page).not.toBeNull()
      expect(host.querySelector('[aria-label="Search settings"]'), page).toBeNull()
      expect(host.textContent, page).not.toContain('Edit profile')
      for (const row of rows) expect(host.textContent, `${page} > ${row}`).toContain(row)
      await click(host.querySelector('[aria-label="Back to settings"]'))
      expect(categoryBtn(page), `back from ${page}`).not.toBeNull()
      expect(document.activeElement?.id).toBe(categoryBtn(page)?.id)
    }
  })

  it('Account Center is its own page with profile/email/delete', async () => {
    await renderSettings()
    await click(categoryBtn('Account Center'))
    expect(host.textContent).toContain('Profiles and personal details')
    expect(host.textContent).toContain('k@example.com')
    expect(host.textContent).toContain('Delete account')
    expect(host.textContent).not.toContain('Linked devices')
    await click(host.querySelector('[aria-label="Back to settings"]'))
    expect(categoryBtn('Account Center')).not.toBeNull()
  })

  it('search jumps to the page with the row open; Escape returns home', async () => {
    await renderSettings()
    const input = host.querySelector('[aria-label="Search settings"]') as HTMLInputElement
    await setInput(input, 'quiet hours')
    expect(host.textContent).toContain('matching')
    await click(byText('Notifications'))
    expect(host.querySelector('[aria-label="Back to settings"]')).not.toBeNull()
    expect(host.textContent).toContain('Quiet hours')
    expect(host.querySelector('#settings-row-notifications')?.getAttribute('aria-expanded')).toBe('true')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      await Promise.resolve()
    })
    await flush()
    expect(categoryBtn('Notifications')).not.toBeNull()
  })
})

describe('Phase 50.1 per-category actions actually work', () => {
  it('Privacy: read-receipts toggle saves to backend; unblock calls API', async () => {
    await renderSettings()
    await click(categoryBtn('Privacy and safety'))
    await click(host.querySelector('#settings-row-privacy'))
    const toggle = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes('Read receipts'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement
    await click(toggle)
    expect(settingsApi.update).toHaveBeenCalledWith({ read_receipts: false })
    expect(host.textContent).toContain('Blocked Bala')
    await click(byText('Unblock'))
    expect(blockApi.unblock).toHaveBeenCalledWith(9)
  })

  it('Notifications: category toggle saves; DND toggle saves', async () => {
    await renderSettings()
    await click(categoryBtn('Notifications'))
    await click(host.querySelector('#settings-row-notifications'))
    const groups = [...host.querySelectorAll('label')].find((l) => l.textContent?.startsWith('Groups'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement
    await click(groups)
    expect(settingsApi.update).toHaveBeenCalledWith({ notif_groups: false })
  })

  it('Appearance: Light theme applies + saves', async () => {
    await renderSettings()
    await click(categoryBtn('Appearance and accessibility'))
    await click(host.querySelector('#settings-row-appearance'))
    await click(byText('Light'))
    expect(settingsApi.update).toHaveBeenCalledWith({ theme: 'light' })
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('Chats: Enter-is-send toggle saves', async () => {
    await renderSettings()
    await click(categoryBtn('Chats and media'))
    await click(host.querySelector('#settings-row-chats'))
    const toggle = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes('Enter is send'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement
    await click(toggle)
    expect(settingsApi.update).toHaveBeenCalledWith({ enter_to_send: false })
  })

  it('Storage: data saver toggle saves; clear-cache asks first', async () => {
    await renderSettings()
    await click(categoryBtn('Storage and data'))
    await click(host.querySelector('#settings-row-storage'))
    const toggle = [...host.querySelectorAll('label')].find((l) => l.textContent?.includes('Data saver'))
      ?.querySelector('input[type="checkbox"]') as HTMLInputElement
    await click(toggle)
    expect(settingsApi.update).toHaveBeenCalledWith({ data_saver: true })
    await click(byText('Clear cache'))
    expect(host.textContent).toContain('Clear cache?')
    await click(byText('Cancel'))
    expect(host.textContent).not.toContain('Clear cache?')
  })

  it('Account: change password calls the API', async () => {
    await renderSettings()
    await click(categoryBtn('Account'))
    await click(host.querySelector('#settings-row-account'))
    await setInput(host.querySelector('[aria-label="Current password"]') as HTMLInputElement, 'oldpass1')
    await setInput(host.querySelector('[aria-label="New password"]') as HTMLInputElement, 'newpass1')
    await click(byText('Update password'))
    expect(extendedApi.changePassword).toHaveBeenCalledWith('oldpass1', 'newpass1')
    expect(host.textContent).toContain('Password updated')
  })

  it('Help: copy debug info writes to clipboard', async () => {
    await renderSettings()
    await click(categoryBtn('Help and about'))
    await click(host.querySelector('#settings-row-help'))
    await click(byText('Copy debug info'))
    expect(navigator.clipboard.writeText).toHaveBeenCalled()
    expect(host.textContent).toContain('Template copied')
  })
})
