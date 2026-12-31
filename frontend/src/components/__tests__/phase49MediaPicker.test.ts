/**
 * Phase 49 — emoji/media picker label + contrast regressions.
 *
 * 1. GIF tab read "GIF GIF" at >=400px: its icon is the text "GIF" and the
 *    tab bar also rendered the "GIF" label next to it.
 * 2. Stickers "Recent" (the default active tab) was white-on-near-white in
 *    light theme (~1.09:1): it used `bg-[var(--primary)]`, but --primary is
 *    an HSL channel triplet ("255 85% 62%") for hsl(var(--primary)), so the
 *    background declaration was invalid and dropped, leaving white text on
 *    the light --bg-primary. The Tailwind `bg-primary` utility wraps the
 *    token in hsl() (white on it is ~5.19:1). Same invalid-var bug hit the
 *    pack/New active tabs, the error Retry button and `border-[var(--border)]`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'

vi.mock('../../services/api', () => ({
  stickerApi: {
    packs: vi.fn(), recent: vi.fn(), use: vi.fn(),
    createPack: vi.fn(), addSticker: vi.fn(),
  },
  aiApi: { generateImage: vi.fn() },
  giphyApi: { trending: vi.fn(), search: vi.fn() },
}))

import { MediaSheet } from '../MediaSheet'
import { stickerApi } from '../../services/api'

const packsMock = stickerApi.packs as any
const recentMock = stickerApi.recent as any

let host: HTMLDivElement
let root: Root

async function renderSheet() {
  await act(async () => {
    root.render(
      React.createElement(MediaSheet, {
        tab: 'sticker',
        onTab: () => {},
        onEmoji: () => {},
        onSticker: () => {},
        onGif: () => {},
        onMemeFile: () => {},
        onClose: () => {},
      }),
    )
  })
}

function buttonByText(text: string) {
  return Array.from(host.querySelectorAll('button')).find(
    b => b.textContent?.trim() === text,
  )
}

function click(el: Element | null | undefined) {
  expect(el).toBeTruthy()
  act(() => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  packsMock.mockResolvedValue({
    success: true,
    data: [{ id: 1, name: 'Fun', is_builtin: true, stickers: [] }],
  })
  recentMock.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('Phase 49 media picker', () => {
  it('GIF tab shows "GIF" once, other tab labels stay', async () => {
    await renderSheet()
    const gif = host.querySelector('button[aria-label="GIFs"]')
    expect(gif).not.toBeNull()
    expect(gif!.textContent?.trim()).toBe('GIF')
    expect(host.querySelector('button[aria-label="Emoji"]')!.textContent).toContain('Emoji')
    expect(host.querySelector('button[aria-label="Stickers"]')!.textContent).toContain('Stickers')
    expect(host.querySelector('button[aria-label="Make a meme"]')!.textContent).toContain('Make a meme')
  })

  it('active sticker tabs get a real primary background, inactive tabs explicit text colour', async () => {
    await renderSheet()
    // Recent is the default active tab.
    const recent = buttonByText('Recent')!
    expect(recent.className).toContain('bg-primary')
    expect(recent.className).toContain('text-primary-foreground')
    expect(recent.className).not.toContain('bg-[var(--primary)]')

    // Switching to a pack moves the same active styling; Recent stays readable.
    click(buttonByText('Fun'))
    expect(buttonByText('Fun')!.className).toContain('bg-primary')
    expect(buttonByText('Fun')!.className).not.toContain('bg-[var(--primary)]')
    expect(buttonByText('Recent')!.className).toContain('text-[var(--text-primary)]')

    // The AI maker tab shares the active styling.
    click(host.querySelector('button[aria-label="Make a sticker with AI"]'))
    const make = host.querySelector('button[aria-label="Make a sticker with AI"]')!
    expect(make.className).toContain('bg-primary')
    expect(make.className).not.toContain('bg-[var(--primary)]')

    // No invalid bare channel-triplet vars anywhere in the picker.
    for (const el of Array.from(host.querySelectorAll('*'))) {
      expect(el.className?.toString() ?? '').not.toContain('bg-[var(--primary)]')
      expect(el.className?.toString() ?? '').not.toContain('border-[var(--border)]')
    }
  })

  it('sticker load-error Retry also gets the real primary background', async () => {
    packsMock.mockRejectedValue(new Error('down'))
    recentMock.mockRejectedValue(new Error('down'))
    await renderSheet()
    const retry = buttonByText('Retry')!
    expect(retry).toBeTruthy()
    expect(retry.className).toContain('bg-primary')
    expect(retry.className).toContain('text-primary-foreground')
    expect(retry.className).not.toContain('bg-[var(--primary)]')
  })
})
