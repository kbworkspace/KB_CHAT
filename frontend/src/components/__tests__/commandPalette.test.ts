// Command palette: Broadcast lists entry dispatches the sidebar event.
import { describe, expect, it } from 'vitest'

import { buildCommands } from '../CommandPalette'

const noop = () => {}

describe('buildCommands', () => {
  it('routes Broadcast lists through kb:open-broadcasts', () => {
    const seen: string[] = []
    const onEvent = (e: Event) => seen.push(e.type)
    window.addEventListener('kb:open-broadcasts', onEvent)
    try {
      const cmds = buildCommands({
        onNewChat: noop,
        onNewGroup: noop,
        onNewStatus: noop,
        onSettings: noop,
        onSaved: noop,
        onCalls: noop,
        onNotifications: noop,
        onToggleTheme: noop,
        onLogout: noop,
      })
      const entry = cmds.find((c) => c.id === 'broadcasts')
      expect(entry?.label).toBe('Broadcast lists')
      entry?.action()
      expect(seen).toEqual(['kb:open-broadcasts'])
    } finally {
      window.removeEventListener('kb:open-broadcasts', onEvent)
    }
  })

  it('keeps the expected command set intact', () => {
    const cmds = buildCommands({
      onNewChat: noop,
      onNewGroup: noop,
      onNewStatus: noop,
      onSettings: noop,
      onSaved: noop,
      onCalls: noop,
      onNotifications: noop,
      onToggleTheme: noop,
      onLogout: noop,
    })
    expect(cmds.map((c) => c.id)).toContain('saved')
    expect(cmds.length).toBeGreaterThan(9)
  })
})

describe('CommandPalette focus vs selection', () => {
  it('clears the active row when focus returns to search, then ArrowDown selects', async () => {
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { act } = await import('react-dom/test-utils')
    const { CommandPalette } = await import('../CommandPalette')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const commands = [
      { id: 'one', label: 'One', icon: null, action: noop, category: 'Actions' },
      { id: 'two', label: 'Two', icon: null, action: noop, category: 'Actions' },
    ]
    try {
      act(() => { root.render(React.createElement(CommandPalette, { open: true, onClose: noop, commands })) })
      const input = host.querySelector('input[aria-label="Search commands"]') as HTMLInputElement
      const buttons = Array.from(host.querySelectorAll('button')) as HTMLButtonElement[]
      expect(buttons.some((b) => b.getAttribute('aria-current') === 'true')).toBe(false)

      act(() => { buttons[0].focus() })
      expect(buttons[0].getAttribute('aria-current')).toBe('true')

      // Tab wrapping back to the search field must not leave a stale highlight.
      act(() => { input.focus() })
      expect(buttons.some((b) => b.getAttribute('aria-current') === 'true')).toBe(false)

      act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })) })
      expect(buttons[0].getAttribute('aria-current')).toBe('true')
    } finally {
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
