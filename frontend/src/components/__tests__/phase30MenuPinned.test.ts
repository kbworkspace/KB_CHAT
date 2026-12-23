// Phase 30 part B: chat menu removals (Theme / Auto-translate / Pinned
// messages), WhatsApp-style pinned bar, Scheduled polish, wallpaper sheet.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
  scheduledApi: {
    list: vi.fn(async () => ({ success: true, data: [] })),
    create: vi.fn(async () => ({ success: true, data: {} })),
    update: vi.fn(async () => ({ success: true, data: {} })),
    cancel: vi.fn(async () => ({ success: true, data: null })),
  },
}))

import { ChatHeader } from '../ChatHeader'
import { PinnedBar, nextPinnedIndex, pinnedPreview, pinnedSender } from '../PinnedBar'
import { WallpaperPanel } from '../WallpaperPanel'
import ScheduleMessage, {
  quickScheduleOptions, scheduleDayLabel, scheduleRelativeLabel, toLocalInputValue,
} from '../ScheduleMessage'
import { scheduledApi } from '../../services/api'
import { getConvWallpaper, setConvWallpaper, convWallpaperView } from '../../utils/wallpapers'

const src = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8')

let root: Root | null = null
let host: HTMLDivElement | null = null
async function render(el: React.ReactElement) {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(el) })
  return host
}
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  host?.remove()
  root = null; host = null
  localStorage.clear()
  vi.clearAllMocks()
})

const conv: any = {
  id: 5, is_group: false, title: 'Asha', avatar_url: null, is_pinned: false,
  is_muted: false, is_archived: false, unread_count: 0, last_message: null,
  members: [
    { user_id: 1, username: 'me', display_name: 'Me', is_online: false },
    { user_id: 2, username: 'asha', display_name: 'Asha', is_online: true },
  ],
}

describe('chat overflow menu removals', () => {
  it('has no Theme, Auto-translate or Pinned messages entry; the rest stays', async () => {
    const el = await render(React.createElement(ChatHeader, {
      conv, currentUserId: 1,
      onBack: () => {}, onInfo: () => {}, onCall: () => {}, onSearch: () => {},
      onAi: () => {}, onSettings: () => {}, onExtras: () => {},
      // Even when callers still pass the old props, nothing renders.
      onTheme: () => {}, autoTranslateOn: true,
    } as any))
    const menuBtn = el.querySelector('[aria-label="More options"]') as HTMLButtonElement
    await act(async () => { menuBtn.click() })
    const labels = [...document.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent?.trim())
    expect(labels).not.toContain('Theme')
    expect(labels.some((l) => l?.includes('Auto-translate'))).toBe(false)
    expect(labels).not.toContain('Pinned messages')
    for (const kept of ['Polls', 'Events', 'Scheduled', 'Insights', 'Chat wallpaper', 'Lock chat', 'Contact info', 'Settings']) {
      expect(labels).toContain(kept)
    }
  })

  it('source: entries and their icons are gone, ExtrasKey stays graceful', () => {
    const header = src('ChatHeader.tsx')
    expect(header).not.toContain("label: 'Theme'")
    expect(header).not.toContain("label: 'Pinned messages'")
    expect(header).not.toContain('Auto-translate on')
    expect(header).not.toMatch(/\bPalette\b|\bLanguages\b/)
    expect(header).toContain("'pinned'") // union member kept for handlers
    expect(header).toContain("'autotranslate'")
    const view = src('ChatView.tsx')
    // Auto-translate already-on keeps working + off chip; handler kept.
    expect(view).toContain('autoTranslateLang={autoTrLang}')
    expect(view).toContain('kz30-autotr')
    expect(view).toContain("key === 'autotranslate'")
    expect(view).toContain('<PinnedBar')
    // Message-menu pin/unpin untouched (verified, not rebuilt).
    expect(src('MessageBubble.tsx')).toContain("is_pinned ? 'Unpin' : 'Pin'")
  })
})

describe('pinned bar', () => {
  const pins = [
    { id: 11, conversation_id: 5, sender_id: 2, sender_display_name: 'Asha', content: 'Meet at 6', is_pinned: true },
    { id: 12, conversation_id: 5, sender_id: 1, sender_display_name: 'Me', content: '', attachments: [{ mime_type: 'image/png', original_filename: 'x.png' }], is_pinned: true },
  ]

  it('hidden when none; shows sender, preview, count and segments', async () => {
    const empty = await render(React.createElement(PinnedBar, {
      messages: [], currentUserId: 1, onJump: () => {}, onUnpin: () => {},
    }))
    expect(empty.querySelector('.kz30-pinned')).toBeNull()
    await act(async () => { root!.unmount() }); host?.remove(); root = null

    const el = await render(React.createElement(PinnedBar, {
      messages: pins, currentUserId: 1, onJump: () => {}, onUnpin: () => {},
    }))
    expect(el.querySelector('.kz30-pinned-sender')?.textContent).toContain('Asha')
    expect(el.querySelector('.kz30-pinned-preview')?.textContent).toBe('Meet at 6')
    expect(el.querySelector('.kz30-pinned-count')?.textContent).toBe('1/2')
    expect(el.querySelectorAll('.kz30-pinned-segments span')).toHaveLength(2)
    expect(el.querySelectorAll('.kz30-pinned-segments span.is-active')).toHaveLength(1)
  })

  it('tap jumps then cycles; unpin needs the shared confirm', async () => {
    const onJump = vi.fn(); const onUnpin = vi.fn()
    const el = await render(React.createElement(PinnedBar, {
      messages: pins, currentUserId: 1, onJump, onUnpin,
    }))
    const main = el.querySelector('.kz30-pinned-main') as HTMLButtonElement
    await act(async () => { main.click() })
    expect(onJump).toHaveBeenCalledWith(pins[0])
    expect(el.querySelector('.kz30-pinned-preview')?.textContent).toBe('📷 Photo')
    expect(el.querySelector('.kz30-pinned-sender')?.textContent).toContain('You')
    await act(async () => { main.click() })
    expect(onJump).toHaveBeenLastCalledWith(pins[1])
    expect(el.querySelector('.kz30-pinned-count')?.textContent).toBe('2/2'.replace('2/2', '1/2'))

    const x = el.querySelector('.kz30-pinned-unpin') as HTMLButtonElement
    await act(async () => { x.click() })
    expect(onUnpin).not.toHaveBeenCalled()
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Unpin') as HTMLButtonElement
    expect(confirm).toBeTruthy()
    await act(async () => { confirm.click() })
    expect(onUnpin).toHaveBeenCalledTimes(1)
  })

  it('preview labels media / encrypted / deleted; index wraps', () => {
    expect(pinnedPreview({ content: 'hi' })).toBe('hi')
    expect(pinnedPreview({ content: '', attachments: [{ mime_type: 'video/mp4' }] })).toBe('🎥 Video')
    expect(pinnedPreview({ content: '', message_type: 'voice' })).toBe('🎤 Voice message')
    expect(pinnedPreview({ content: '', attachments: [{ mime_type: 'application/pdf', original_filename: 'notes.pdf' }] })).toBe('📎 notes.pdf')
    expect(pinnedPreview({ is_encrypted: true, content: 'x' })).toContain('Encrypted')
    expect(pinnedPreview({ is_deleted: true, content: 'x' })).toBe('Deleted message')
    expect(pinnedSender({ sender_id: 1 }, 1)).toBe('You')
    expect(nextPinnedIndex(0, 3)).toBe(1)
    expect(nextPinnedIndex(2, 3)).toBe(0)
    expect(nextPinnedIndex(0, 1)).toBe(0)
    expect(nextPinnedIndex(0, 0)).toBe(0)
  })
})

describe('scheduled polish + API honesty', () => {
  it('day / relative labels and quick picks are future-dated', () => {
    const now = new Date(2026, 11, 23, 10, 0)
    expect(scheduleDayLabel(new Date(2026, 11, 23, 18, 0).toISOString(), now)).toBe('Today')
    expect(scheduleDayLabel(new Date(2026, 11, 24, 9, 0).toISOString(), now)).toBe('Tomorrow')
    expect(scheduleDayLabel(new Date(2026, 11, 29, 9, 0).toISOString(), now)).toMatch(/29/)
    expect(scheduleRelativeLabel(new Date(now.getTime() + 25 * 60000).toISOString(), now)).toBe('in 25 min')
    expect(scheduleRelativeLabel(new Date(now.getTime() + 3 * 3600000).toISOString(), now)).toBe('in 3 h')
    expect(scheduleRelativeLabel(new Date(now.getTime() + 2 * 86400000).toISOString(), now)).toBe('in 2 days')
    const opts = quickScheduleOptions(new Date(2026, 11, 23, 21, 30))
    expect(opts.map((o) => o.label)).toEqual(['In 1 hour', 'Tomorrow 8 pm', 'Tomorrow 9 am'])
    for (const o of opts) expect(new Date(o.value).getTime()).toBeGreaterThan(new Date(2026, 11, 23, 21, 30).getTime())
  })

  it('datetime-local round-trips as a real instant (timezone fix)', () => {
    const iso = new Date(2026, 11, 24, 9, 30).toISOString()
    expect(toLocalInputValue(iso)).toBe('2026-12-24T09:30')
    expect(new Date(toLocalInputValue(iso)).toISOString()).toBe(iso)
  })

  it('empty state + chips render; scheduling posts ISO, no fake send-now', async () => {
    const el = await render(React.createElement(ScheduleMessage, { convId: 5 }))
    expect(el.textContent).toContain('Nothing scheduled')
    expect(el.textContent).not.toContain('Send now')
    const chips = [...el.querySelectorAll('.kz30-sched-chips button')].map((b) => b.textContent)
    expect(chips).toContain('In 1 hour')
    expect(chips).toContain('Tomorrow 9 am')

    const ta = el.querySelector('#kz30-sched-content') as HTMLTextAreaElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(ta, 'Happy birthday!')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const chip = [...el.querySelectorAll('.kz30-sched-chips button')].find((b) => b.textContent === 'Tomorrow 9 am') as HTMLButtonElement
    await act(async () => { chip.click() })
    expect(el.querySelector('.kz30-sched-when-preview')?.textContent).toContain('Tomorrow')
    const submit = el.querySelector('.kz30-sched-submit') as HTMLButtonElement
    await act(async () => { submit.click() })
    expect(scheduledApi.create).toHaveBeenCalledTimes(1)
    const payload = (scheduledApi.create as any).mock.calls[0][1]
    expect(payload.content).toBe('Happy birthday!')
    expect(payload.scheduled_at).toMatch(/Z$/) // real instant, not naive local
    expect(new Date(payload.scheduled_at).getHours()).toBe(9)
  })

  it('cards show day chips; edit reschedules via PATCH; cancel confirms', async () => {
    const tomorrow9 = new Date(); tomorrow9.setDate(tomorrow9.getDate() + 1); tomorrow9.setHours(9, 0, 0, 0)
    ;(scheduledApi.list as any).mockResolvedValue({
      success: true,
      data: [{ id: 7, content: 'Call amma', scheduled_at: tomorrow9.toISOString(), sent: false }],
    })
    const el = await render(React.createElement(ScheduleMessage, { convId: 5 }))
    expect(el.querySelector('.kz30-sched-day')?.textContent).toBe('Tomorrow')
    expect(el.textContent).toContain('Call amma')
    expect(el.textContent).toContain('1 scheduled')

    const edit = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Edit / reschedule')) as HTMLButtonElement
    await act(async () => { edit.click() })
    expect(el.textContent).toContain('Edit scheduled message')
    expect((el.querySelector('#kz30-sched-content') as HTMLTextAreaElement).value).toBe('Call amma')
    expect((el.querySelector('#kz30-sched-when') as HTMLInputElement).value).toBe(toLocalInputValue(tomorrow9.toISOString()))
    const save = el.querySelector('.kz30-sched-submit') as HTMLButtonElement
    await act(async () => { save.click() })
    expect(scheduledApi.update).toHaveBeenCalledWith(7, expect.objectContaining({ content: 'Call amma' }))

    const cancel = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Cancel')) as HTMLButtonElement
    await act(async () => { cancel.click() })
    expect(scheduledApi.cancel).not.toHaveBeenCalled()
    const confirm = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Cancel message') as HTMLButtonElement
    await act(async () => { confirm.click() })
    expect(scheduledApi.cancel).toHaveBeenCalledWith(7)
  })
})

describe('wallpaper full sheet', () => {
  const props = (over: any = {}) => ({
    convId: 5, convTitle: 'Asha', convWp: 'dots', convAccent: 'rose',
    globalWallpaperId: 'gradient', customUrl: null, message: null,
    onClose: vi.fn(), onSelect: vi.fn(), onSelectAccent: vi.fn(),
    onUploadFile: vi.fn(), onRemoveCustom: vi.fn(), onAiArt: vi.fn(),
    ...over,
  })

  it('preview mock, grid (global/default/dots/gradient/custom/AI), selected ring, accents', async () => {
    const p = props()
    const el = await render(React.createElement(WallpaperPanel, p))
    expect(el.querySelector('.kz30-wall')).toBeTruthy()
    expect(el.querySelectorAll('.kz30-wall-bubble')).toHaveLength(3)
    const labels = [...el.querySelectorAll('.kz30-wall-swatch')].map((b) => b.getAttribute('aria-label'))
    for (const want of ['Global wallpaper', 'Default wallpaper', 'Dots wallpaper, selected', 'Gradient wallpaper', 'Custom wallpaper', 'AI art wallpaper']) {
      expect(labels).toContain(want)
    }
    expect(el.querySelector('.kz30-wall-swatch.is-selected .kz30-wall-check')).toBeTruthy()
    expect(el.querySelector('[aria-label="Rose accent, selected"]')).toBeTruthy()
    expect(el.querySelector('.kz30-wall-reset')).toBeTruthy()

    const ocean = [...el.querySelectorAll('.kz30-wall-swatch')].find((b) => b.getAttribute('aria-label') === 'Ocean wallpaper') as HTMLButtonElement
    await act(async () => { ocean.click() })
    expect(p.onSelect).toHaveBeenCalledWith('ocean')
    const global = [...el.querySelectorAll('.kz30-wall-swatch')].find((b) => b.getAttribute('aria-label') === 'Global wallpaper') as HTMLButtonElement
    await act(async () => { global.click() })
    expect(p.onSelect).toHaveBeenCalledWith(null)
    const ai = [...el.querySelectorAll('.kz30-wall-swatch')].find((b) => b.getAttribute('aria-label') === 'AI art wallpaper') as HTMLButtonElement
    await act(async () => { ai.click() })
    expect(p.onAiArt).toHaveBeenCalled()
    const accent = el.querySelector('[aria-label="Blue accent"]') as HTMLButtonElement
    await act(async () => { accent.click() })
    expect(p.onSelectAccent).toHaveBeenCalledWith('blue')
  })

  it('Escape and back close; strip is gone from ChatView', async () => {
    const p = props({ convWp: null, convAccent: null })
    const el = await render(React.createElement(WallpaperPanel, p))
    expect(el.querySelector('.kz30-wall-reset')).toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(p.onClose).toHaveBeenCalledTimes(1)
    const back = el.querySelector('.kz30-wall-back') as HTMLButtonElement
    await act(async () => { back.click() })
    expect(p.onClose).toHaveBeenCalledTimes(2)

    const view = src('ChatView.tsx')
    expect(view).toContain('<WallpaperPanel')
    expect(view).not.toContain('settings-wallpaper-btn')
    expect(view).not.toContain('Chat wallpaper — this conversation only')
  })

  it("'default' is a real plain per-chat override; '' resets to global", () => {
    setConvWallpaper(5, 'default')
    expect(getConvWallpaper(5)).toBe('default')
    expect(convWallpaperView(5, 'gradient').style.backgroundImage).toBeUndefined()
    setConvWallpaper(5, '')
    expect(getConvWallpaper(5)).toBeNull()
    expect(convWallpaperView(5, 'gradient').style.backgroundImage).toContain('linear-gradient')
  })
})

describe('phase30.css + wiring', () => {
  it('kz30 styles: 44px targets, high contrast, reduced motion, scrollable sheet', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'phase30.css'), 'utf8')
    expect(css).toContain('.kz30-pinned-main')
    expect(css).toMatch(/\.kz30-pinned-unpin \{[^}]*width: 44px/)
    expect(css).toMatch(/\.kz30-wall \{[^}]*position: fixed/)
    expect(css).toMatch(/\.kz30-wall-scroll \{[^}]*overflow-y: auto/)
    expect(css).toMatch(/\.kz30-wall-accent-dot \{[^}]*width: 44px/)
    expect(css).toMatch(/\.kz30-sched \{[^}]*overflow-y: auto/)
    expect(css).toContain('html[data-high-contrast="true"]')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    const main = readFileSync(join(__dirname, '..', '..', 'main.tsx'), 'utf8')
    expect(main.indexOf("import './phase30.css'")).toBeGreaterThan(main.indexOf("import './index.css'"))
  })
})
