import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot } from 'react-dom/client'
import React from 'react'
import { usePrefersReducedMotion } from '../useMediaQuery'

describe('usePrefersReducedMotion', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('reflects the media query and updates when it changes', () => {
    let listener: (() => void) | undefined
    const media = {
      matches: false,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn((_event: string, callback: () => void) => {
        listener = callback
      }),
      removeEventListener: vi.fn(),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => media))

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    function Probe() {
      return React.createElement('span', null, usePrefersReducedMotion() ? 'reduced' : 'full')
    }

    act(() => root.render(React.createElement(Probe)))
    expect(host.textContent).toBe('full')

    media.matches = true
    act(() => listener?.())
    expect(host.textContent).toBe('reduced')

    act(() => root.unmount())
    expect(media.removeEventListener).toHaveBeenCalled()
  })
})
