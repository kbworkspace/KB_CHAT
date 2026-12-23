import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { NAV_LABELS, NAV_STRINGS, mainNavigationLabel, navAriaLabel, navLabel } from '../../utils/i18n'
import {
  compressedFilename,
  pickSmaller,
  readMediaUploadQuality,
  shouldCompress,
  targetDimensions,
} from '../../utils/mediaQuality'
import { DesktopNav, MobileNav, NAV_TABS } from '../MobileNav'
import { useSettingsStore } from '../../store/settings'

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

afterEach(() => {
  act(() => useSettingsStore.setState({ app_language: 'en' }))
})

describe('phase26.1 Tamil main navigation', () => {
  it('i18n map is complete for every nav tab in en + ta', () => {
    for (const tab of NAV_TABS) {
      expect(NAV_LABELS.en[tab.id]).toBe(tab.label)
      expect(NAV_LABELS.ta[tab.id]).toBeTruthy()
    }
    expect(NAV_LABELS.ta).toEqual({
      chats: 'அரட்டைகள்',
      status: 'நிலை',
      calls: 'அழைப்புகள்',
      communities: 'சமூகங்கள்',
      channels: 'சேனல்கள்',
      ai: 'AI',
    })
    expect(NAV_STRINGS.ta.mainNavigation).toBeTruthy()
    expect(NAV_STRINGS.ta.unread).toBeTruthy()
    expect(navLabel('chats', 'ta')).toBe('அரட்டைகள்')
    expect(navLabel('chats', 'en')).toBe('Chats')
    expect(navLabel('chats', 'hi')).toBe('Chats') // unknown falls back
    expect(navLabel('chats', undefined)).toBe('Chats')
    expect(mainNavigationLabel('ta')).toBe(NAV_STRINGS.ta.mainNavigation)
    expect(navAriaLabel('chats', 3, 'en')).toBe('Chats, 3 unread')
    expect(navAriaLabel('chats', 3, 'ta')).toContain('அரட்டைகள்')
    expect(navAriaLabel('chats', 3, 'ta')).toContain(NAV_STRINGS.ta.unread)
    expect(navAriaLabel('status', null, 'ta')).toBe('நிலை')
  })

  it('MobileNav + DesktopNav render Tamil labels/aria/title from app_language', () => {
    act(() => useSettingsStore.setState({ app_language: 'ta' }))
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      act(() => {
        root.render(
          React.createElement(MobileNav, {
            active: 'chats',
            onTabChange: () => {},
            unreadCounts: { chats: 2 },
          }),
        )
      })
      const nav = host.querySelector('nav')!
      expect(nav.getAttribute('aria-label')).toBe(NAV_STRINGS.ta.mainNavigation)
      const buttons = Array.from(host.querySelectorAll('[data-nav-tab]'))
      expect(buttons.map((b) => b.textContent?.replace(/[0-9+]/g, '').trim())).toEqual([
        'அரட்டைகள்', 'நிலை', 'அழைப்புகள்', 'சமூகங்கள்', 'சேனல்கள்', 'AI',
      ])
      expect(buttons[0].getAttribute('aria-label')).toContain(NAV_STRINGS.ta.unread)

      act(() => {
        root.render(
          React.createElement(DesktopNav, {
            active: 'status',
            onTabChange: () => {},
            unreadCounts: {},
          }),
        )
      })
      const desktopButtons = Array.from(host.querySelectorAll('[data-nav-tab]'))
      expect(desktopButtons[0].getAttribute('title')).toBe('அரட்டைகள்')
      expect(desktopButtons[1].textContent?.trim()).toBe('நிலை')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('language row honestly says Settings + main navigation', () => {
    const shared = read('../settings/shared.tsx')
    expect(shared).toContain('Tamil covers Settings and the main navigation now')
    expect(shared).toContain('the rest of Kronizen is still English')
  })
})

describe('phase26.1 media upload quality decision logic', () => {
  it('standard compresses jpeg/png/webp only; original never', () => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(shouldCompress({ type }, 'standard')).toBe(true)
      expect(shouldCompress({ type }, 'original')).toBe(false)
    }
    for (const type of ['image/gif', 'video/mp4', 'application/pdf', 'audio/ogg', '']) {
      expect(shouldCompress({ type }, 'standard')).toBe(false)
    }
  })

  it('target dimensions cap longest side at 1600, never upscale', () => {
    expect(targetDimensions(3200, 2400)).toEqual({ width: 1600, height: 1200 })
    expect(targetDimensions(1200, 3200)).toEqual({ width: 600, height: 1600 })
    expect(targetDimensions(1600, 900)).toEqual({ width: 1600, height: 900 })
    expect(targetDimensions(800, 600)).toEqual({ width: 800, height: 600 })
    expect(targetDimensions(0, 0)).toEqual({ width: 0, height: 0 })
  })

  it('filename, smaller-pick and stored quality reading', () => {
    expect(compressedFilename('photo.png')).toBe('photo.jpg')
    expect(compressedFilename('IMG.2026.webp')).toBe('IMG.2026.jpg')
    expect(compressedFilename('')).toBe('photo.jpg')
    const big = { size: 100 }
    const small = { size: 50 }
    expect(pickSmaller(big, small)).toBe(small)
    expect(pickSmaller(small, big)).toBe(small)
    const store = (v: string | null) => ({ getItem: () => v })
    expect(readMediaUploadQuality(store('"original"'))).toBe('original')
    expect(readMediaUploadQuality(store('"standard"'))).toBe('standard')
    expect(readMediaUploadQuality(store('"tiny"'))).toBe('standard')
    expect(readMediaUploadQuality(store('not json'))).toBe('standard')
    expect(readMediaUploadQuality(store(null))).toBe('standard')
    expect(readMediaUploadQuality(null)).toBe('standard')
  })

  it('wiring: server key, upload path compresses, avatar untouched, honest UI', () => {
    const store = read('../../store/settings.ts')
    expect(store).toContain("'media_upload_quality',")
    expect(store).toContain("media_upload_quality: 'standard'")
    const api = read('../../services/api.ts')
    expect(api).toContain('maybeCompressForUpload(file)')
    // Avatar endpoint sends the file as-is.
    const avatarBlock = api.slice(api.indexOf('avatar:'))
    expect(avatarBlock).toContain("fd.append('file', file)")
    const ws = read('../settings/WhatsAppSettings.tsx')
    expect(ws).toContain('k="media_upload_quality"')
    expect(ws).toContain('Standard (smaller, faster)')
    expect(ws).toContain('videos and files always send at original quality')
    expect(ws).not.toContain('Uploads always send at original quality')
  })
})

describe('phase26.1 preview privacy copy + search keywords', () => {
  it('toggle desc covers popups + offline notifications', () => {
    const shared = read('../settings/shared.tsx')
    expect(shared).toContain('popups and offline notifications')
  })
  it('settings search keywords cover export/preview/quality/tamil/nav', () => {
    const ws = read('../settings/WhatsAppSettings.tsx')
    for (const term of ['export', 'preview privacy', 'compress', 'tamil', 'navigation']) {
      expect(ws).toContain(term)
    }
  })
  it('settings search matches every word, not the whole phrase', () => {
    // Live re-check 2026-12-23: "Group notifications" and "Export my data"
    // found nothing because the whole phrase had to appear contiguously.
    const ws = read('../settings/WhatsAppSettings.tsx')
    expect(ws).toContain('settingsSearchMatches')
    const util = read('../../utils/settingsSearch.ts')
    expect(util).toContain('split(/\\s+/)')
    expect(util).toContain('terms.every((term) => haystack.includes(term))')
  })
})
