/**
 * Phase 16 — Kryzen renamed to Kronizen with a new brand logo.
 * User-visible surfaces carry the new name; internal identifiers
 * (package id, storage keys, CSS classes, cache names) stay put so
 * existing installs, sessions and data keep working.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('Kronizen rebrand', () => {
  it('title, meta and manifest use Kronizen + new logo', () => {
    const index = read('index.html')
    expect(index).toContain('<title>Kronizen — Connect. Chat. Share.</title>')
    expect(index).toContain('content="Kronizen"')
    expect(index).toContain('href="/kronizen-logo.svg"')
    expect(index).not.toContain('Kryzen')
    const manifest = JSON.parse(read('public/manifest.webmanifest'))
    expect(manifest.name).toContain('Kronizen')
    expect(manifest.short_name).toBe('Kronizen')
    expect(manifest.icons[0].src).toBe('/kronizen-logo.svg')
  })

  it('key surfaces say Kronizen, never Kryzen', () => {
    for (const file of [
      'src/pages/LandingPage.tsx',
      'src/pages/LoginPage.tsx',
      'src/pages/SignupPage.tsx',
      'src/pages/KBAIPage.tsx',
      'src/components/ChatSidebar.tsx',
      'src/components/AgentPanel.tsx',
      'src/components/BootSplash.tsx',
    ]) {
      const src = read(file)
      expect(src, file).toContain('Kronizen')
      expect(src, file).not.toContain('Kryzen')
    }
    expect(read('src/pages/KBAIPage.tsx')).toContain('Kronizen AI')
  })

  it('brand logo is the inline origami-bird mark, no PNG', () => {
    const logo = read('src/components/BrandLogo.tsx')
    expect(logo).toContain('origami bird')
    expect(logo).toContain('64,140 232,220 132,302')
    expect(logo).not.toContain('.png')
    const svg = read('public/kronizen-logo.svg')
    expect(svg).toContain('aria-label="Kronizen"')
    expect(svg).toContain('origami bird')
    expect(svg).toContain('#f2d38a')
  })

  it('internal identifiers are unchanged', () => {
    expect(read('capacitor.config.ts')).toContain("appId: 'com.kryzen.chat'")
    expect(read('capacitor.config.ts')).toContain("appName: 'Kronizen'")
    expect(read('index.html')).toContain('kryzen:chunk-recovery-at')
    expect(read('public/app-sw.js')).toContain('kryzen-shell')
  })
})
