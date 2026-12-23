/**
 * Phase 18 items 4-5 — full light theme + GroupPanel confirmations.
 * Contrast ratios are computed from the actual tokens in index.css,
 * not hard-coded expectations.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { applyTheme, getAccentVars, resolveTheme } from '../../store/settings'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const css = read('src/index.css')
const lightBlock = css.slice(css.indexOf('Phase 18 — full light theme'))
const indexHtml = read('index.html')
const shared = read('src/components/settings/shared.tsx')
const store = read('src/store/settings.ts')
const groupPanel = read('src/components/GroupPanel.tsx')
const confirmDialog = read('src/components/ConfirmDialog.tsx')

function token(name: string): string {
  const m = lightBlock.match(new RegExp(`${name}:\\s*([^;!]+)`))
  if (!m) throw new Error(`missing light token ${name}`)
  return m[1].trim()
}
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '')
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}
function hslTripletToRgb(triplet: string): [number, number, number] {
  const [h, s, l] = triplet.split(/\s+/).map((v) => parseFloat(v))
  const sn = s / 100
  const ln = l / 100
  const c = (1 - Math.abs(2 * ln - 1)) * sn
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = ln - c / 2
  const seg: [number, number, number][] = [
    [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
  ]
  const rgb = seg[Math.floor(h / 60) % 6]
  return rgb.map((v) => Math.round((v + m) * 255)) as [number, number, number]
}
function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
function ratio(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('Phase 18 light token contrast (computed)', () => {
  const surfaces: Record<string, [number, number, number]> = {
    'bg-primary': hexToRgb(token('--bg-primary')),
    'bg-secondary': hexToRgb(token('--bg-secondary')),
    'bg-tertiary': hexToRgb(token('--bg-tertiary')),
    background: hslTripletToRgb(token('--background')),
    card: hslTripletToRgb(token('--card')),
    muted: hslTripletToRgb(token('--muted')),
  }
  it('main and secondary text clear 4.5:1 on every light surface', () => {
    for (const name of ['--text-primary', '--text-secondary', '--text-tertiary']) {
      const fg = hexToRgb(token(name))
      for (const [surface, bg] of Object.entries(surfaces)) {
        expect(ratio(fg, bg), `${name} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    const mutedFg = hslTripletToRgb(token('--muted-foreground'))
    for (const surface of ['background', 'card', 'muted']) {
      expect(ratio(mutedFg, surfaces[surface]), `muted-foreground on ${surface}`).toBeGreaterThanOrEqual(4.5)
    }
    const fg = hslTripletToRgb(token('--foreground'))
    expect(ratio(fg, surfaces.background)).toBeGreaterThanOrEqual(4.5)
  })

  it('semantic text and destructive fills clear 4.5:1', () => {
    for (const name of ['--error', '--success', '--warning']) {
      expect(ratio(hexToRgb(token(name)), surfaces['bg-secondary']), name).toBeGreaterThanOrEqual(4.5)
      expect(ratio(hexToRgb(token(name)), surfaces['bg-primary']), name).toBeGreaterThanOrEqual(4.5)
    }
    // ConfirmDialog danger button: white on its red.
    const danger = css.match(/\.confirm-danger \{ background: (#[0-9a-f]{6})/i)![1]
    expect(ratio([255, 255, 255], hexToRgb(danger))).toBeGreaterThanOrEqual(4.5)
    expect(ratio([255, 255, 255], hexToRgb('#c62828'))).toBeGreaterThanOrEqual(4.5)
  })

  it('light tokens beat the preset store inline dark vars', () => {
    for (const name of ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--bg-elevated', '--bg-surface', '--glass-a']) {
      expect(lightBlock).toContain(`${name}:`)
      expect(lightBlock).toMatch(new RegExp(`${name}:[^;]*!important`))
    }
    expect(lightBlock).toContain('color-scheme: light')
  })

  it('hardcoded dark surfaces are overridden per main area; media stays dark', () => {
    for (const sel of [
      '.glass', '.bottom-nav', '.mobile-header', '.chat-header', '.search-bar',
      '.msg-bubble-received', '.msg-bubble-ai', '.composer-textarea', '.composer-wrapper',
      '.bottom-sheet', '.modal-content', '[role="menu"]', '.kryzen-menu-popover',
      '.confirm-card', '.phase14-toast', '.input', '.auth-input',
      '.settings-toggle::before', '.channel-card', '.channel-search',
      '.communities-card-desc', '.calls-subtitle', '.ai-mode-row',
    ]) {
      expect(lightBlock, sel).toContain(`html[data-theme="light"] ${sel}`)
    }
    expect(lightBlock).toContain('html[data-theme="light"] .status-viewer { background: #060608')
    expect(lightBlock).toContain('html[data-theme="light"] .call-screen-v2')
  })
})

describe('Phase 18 theme preference behaviour', () => {
  it('resolveTheme: explicit wins, system follows OS, unknown defaults dark', () => {
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme(null, false)).toBe('dark')
    expect(resolveTheme(undefined, false)).toBe('dark')
    expect(resolveTheme('bogus', false)).toBe('dark')
  })

  it('new users default dark; stored/server explicit choices preserved', () => {
    expect(store).toContain("theme: 'dark'")
    expect(store).toContain("data.theme === 'system') continue")
    expect(store).toContain('hadLocalTheme')
  })

  it('boot script paints the stored preference with no flash, default dark', () => {
    expect(indexHtml).toContain("localStorage.getItem('kb_setting_theme')")
    expect(indexHtml).toContain('root.dataset.theme = resolved')
    expect(indexHtml).toContain('html[data-theme="light"] { background: #f5f5f7')
    expect(indexHtml).not.toContain("|| 'system'")
  })

  it('settings segmented control is honest and labelled', () => {
    expect(shared).toContain('role="group" aria-label="App theme"')
    expect(shared).toContain('System follows your device appearance and updates live')
    expect(shared).not.toContain('Light mode is not finished yet')
    expect(shared).toContain('new accounts start in Dark')
  })

  it('light accent family darkens text colours, keeps the fill hue', () => {
    for (const accent of ['violet', 'amber', 'cyan', 'gold', 'emerald']) {
      const dark = getAccentVars(accent, 'dark')
      const light = getAccentVars(accent, 'light')
      expect(light['--primary']).toBe(dark['--primary'])
      const lightness = (v: string) => parseFloat(v.match(/(\d+(?:\.\d+)?)%\)$/)![1])
      expect(lightness(light['--accent-primary'])).toBeLessThanOrEqual(40)
      expect(lightness(light['--accent-tertiary'])).toBeLessThanOrEqual(32)
    }
  })
})

describe('Phase 18 applyTheme live system following', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('dark')
  })

  function mockSystem(initialDark: boolean) {
    const listeners = new Set<(e: MediaQueryListEvent) => void>()
    const query = {
      matches: initialDark,
      media: '(prefers-color-scheme: dark)',
      addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
    }
    vi.stubGlobal('matchMedia', () => query)
    return {
      flip(dark: boolean) {
        query.matches = dark
        listeners.forEach((fn) => fn({ matches: dark } as MediaQueryListEvent))
      },
      listenerCount: () => listeners.size,
    }
  }

  it('system repaints live on OS flip; explicit choice unsubscribes', () => {
    const system = mockSystem(false)
    applyTheme('system', 'violet')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
    system.flip(true)
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    applyTheme('light', 'violet')
    expect(system.listenerCount()).toBe(0)
    system.flip(true)
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})

describe('Phase 18 GroupPanel confirmations', () => {
  it('no native confirm remains; all 9 actions use the shared dialog', () => {
    expect(groupPanel).not.toMatch(/(?<![\w.])confirm\(/)
    expect(groupPanel).not.toContain('window.confirm')
    expect(groupPanel.match(/setPendingConfirm\(\{/g)).toHaveLength(9)
    expect(groupPanel).toContain("import { ConfirmDialog } from './ConfirmDialog'")
    expect(groupPanel).toContain('busy={confirmBusy}')
  })

  it('every dialog names its item with a destructive confirm label', () => {
    for (const title of [
      'Shuffle Secret Santa?',
      'Reveal all matches?',
      'Create a new invite link?',
      'Disable the invite link?',
      'Transfer ownership to ${name}?',
      'Remove ${name}?',
      'Leave ${groupName}?',
      'Clear chat with ${groupName}?',
      'Block ${name}?',
    ]) {
      expect(groupPanel, title).toContain(title)
    }
    expect(groupPanel).toContain('handleRemove(m.user_id, m.display_name)')
    // Phase 28: Leave is group-only (1:1 Contact Info has no Leave).
    expect(groupPanel).toContain("confirmLabel: 'Leave group'")
    expect(groupPanel).not.toContain('Leave chat')
    for (const label of ['Shuffle matches', 'Reveal matches', 'Disable link', 'Transfer ownership', 'Remove member', 'Clear chat']) {
      expect(groupPanel, label).toContain(`confirmLabel: '${label}'`)
    }
  })

  it('shared dialog: Cancel first + autofocused, Escape, alertdialog', () => {
    expect(confirmDialog).toContain('role="alertdialog"')
    expect(confirmDialog).toContain('useEscapeKey(onCancel, true)')
    const cancelAt = confirmDialog.indexOf('confirm-cancel')
    const dangerAt = confirmDialog.indexOf('confirm-danger')
    expect(cancelAt).toBeGreaterThan(-1)
    expect(cancelAt).toBeLessThan(dangerAt)
    expect(confirmDialog).toContain('autoFocus')
    expect(css).toContain('.confirm-danger { background: #c93a3a; color: #fff; }')
  })
})
