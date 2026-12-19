import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { AccentPicker } from '../settings/shared'
import { useSettingsStore } from '../../store/settings'

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.setState({ accent_color: 'crimson' } as any)
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

describe('AccentPicker', () => {
  it('names the selected accent and marks it with more than colour', () => {
    act(() => { root.render(React.createElement(AccentPicker)) })
    const crimson = host.querySelector('button[aria-label="Crimson accent colour"]')
    expect(crimson).not.toBeNull()
    expect(crimson!.getAttribute('aria-pressed')).toBe('true')
    expect(crimson!.querySelector('.settings-accent-swatch')).not.toBeNull()
    expect(crimson!.querySelector('.settings-accent-check')).not.toBeNull()
    expect(host.textContent).toContain('Selected: Crimson')
    expect(host.querySelector('button[aria-label="Blue accent colour"]')).not.toBeNull()
  })
})
