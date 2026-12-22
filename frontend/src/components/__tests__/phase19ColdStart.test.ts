/**
 * Phase 19 track B — Render free-tier cold start (~1 min).
 *
 * The shell/JS can paint long before the API/auth answers. Before this,
 * BootSplash expired at 2450ms regardless and revealed a bare
 * "Initializing..." spinner with no explanation. Now App passes
 * ready={auth initialized}: while not ready the splash holds, at ~4s it
 * says the free server is waking (up to a minute), at ~15s it offers a
 * clickable Retry (reload) and keeps the waiting text. Warm loads and
 * the Phase 15.3 first-press dismiss contract are unchanged — except a
 * press ON Retry, which must not dismiss/unmount the button before its
 * click lands. index.html carries the same notice pre-React for the
 * cached-shell-but-bundle-still-loading case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { BootSplash } from '../BootSplash'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')
let host: HTMLDivElement
let root: Root
let onDone: ReturnType<typeof vi.fn>

function render(ready?: boolean) {
  act(() => {
    root.render(React.createElement(BootSplash, { onDone, ...(ready === undefined ? {} : { ready }) }))
  })
}
const overlay = () => host.querySelector('.boot-overlay')
const retryBtn = () => host.querySelector<HTMLButtonElement>('[data-boot-retry]')

beforeEach(() => {
  vi.useFakeTimers()
  onDone = vi.fn()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('phase 19 cold-start splash', () => {
  it('warm load (ready default): unchanged intro, gone at 2450ms, no waking text', () => {
    render()
    expect(overlay()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1950) })
    expect(overlay()!.className).toContain('boot-leaving')
    expect(host.textContent).not.toContain('Waking Kronizen')
    act(() => { vi.advanceTimersByTime(500) })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('cold start: holds past 2450ms, waking text at ~4s, Retry at ~15s', () => {
    render(false)
    act(() => { vi.advanceTimersByTime(2450) })
    expect(onDone).not.toHaveBeenCalled()
    expect(overlay()).not.toBeNull()
    expect(overlay()!.className).not.toContain('boot-leaving')
    expect(host.textContent).not.toContain('Waking Kronizen')
    act(() => { vi.advanceTimersByTime(1550) }) // t=4000
    expect(host.textContent).toContain('Waking Kronizen')
    expect(host.textContent).toContain('up to a minute')
    expect(retryBtn()).toBeNull()
    act(() => { vi.advanceTimersByTime(10999) }) // t=14999
    expect(retryBtn()).toBeNull()
    act(() => { vi.advanceTimersByTime(1) }) // t=15000
    expect(retryBtn()).not.toBeNull()
    expect(host.textContent).toContain('Waking Kronizen') // waiting text kept
    expect(host.textContent).toContain('Still waiting is fine')
    // Overlay is pointer-events-none; the button opts back in.
    expect(retryBtn()!.style.pointerEvents).toBe('auto')
    expect(overlay()!.getAttribute('aria-hidden')).toBeNull()
  })

  it('pressing Retry does not dismiss the splash; its click reloads', () => {
    const reload = vi.fn()
    Object.defineProperty(window, 'location', {
      value: { ...window.location, reload }, configurable: true,
    })
    render(false)
    act(() => { vi.advanceTimersByTime(15000) })
    const btn = retryBtn()!
    act(() => {
      btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    })
    expect(onDone).not.toHaveBeenCalled() // not unmounted before click
    act(() => {
      btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onDone).not.toHaveBeenCalled()
    act(() => { btn.click() })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('first press elsewhere still dismisses immediately, even while waking (15.3)', () => {
    render(false)
    act(() => { vi.advanceTimersByTime(5000) })
    expect(host.textContent).toContain('Waking Kronizen')
    act(() => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
    })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('init landing mid-wake fades the splash out promptly', () => {
    render(false)
    act(() => { vi.advanceTimersByTime(6000) })
    expect(host.textContent).toContain('Waking Kronizen')
    render(true)
    expect(overlay()!.className).toContain('boot-leaving')
    act(() => { vi.advanceTimersByTime(500) })
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('App wires auth initialized into the splash ready prop', () => {
    const app = read('src/App.tsx')
    expect(app).toContain('useAuthStore(s=> s.initialized)')
    expect(app).toContain('<BootSplash onDone={endBoot} ready={initialized} />')
  })

  it('index.html pre-React notice: 4s waking, 15s retry, clears when app renders', () => {
    const html = read('index.html')
    expect(html).toContain('Waking Kronizen')
    expect(html).toContain('up to a minute on first visit')
    expect(html).toContain('show(false); }, 4000')
    expect(html).toContain('show(true); }, 15000')
    expect(html).toContain('root.childElementCount')
    // Phase 8.1 stale-chunk recovery untouched.
    expect(html).toContain('kryzen:chunk-recovery-at')
    expect(html).toContain('showRecovery')
  })

  it('app shell is precached by the service worker (cached-shell path)', () => {
    const sw = read('public/app-sw.js')
    expect(sw).toContain("'/index.html'")
    expect(sw).toContain('cache.addAll(SHELL)')
    const pwa = read('src/utils/pwa.ts')
    expect(pwa).toContain("APP_SW_URL = '/app-sw.js'")
    expect(pwa).toContain("updateViaCache: 'none'")
  })
})
