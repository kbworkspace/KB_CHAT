/**
 * Phase 16.2 — live re-check of 4016148: chat-home bird tiles and the
 * splash wordmark/tagline passed, but the splash's large bird was an
 * external <img src="/kronizen-logo.svg"> laying out 275x0 (invisible)
 * on /chat reloads. The SVG file has a viewBox but no intrinsic
 * width/height, so height:auto collapsed until load; root only worked
 * from cache. Fix: inline BrandLogo SVG in an explicitly-sized box.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('Phase 16.2 splash bird inline SVG', () => {
  it('boot splash uses inline BrandLogo, no external logo img', () => {
    const splash = read('src/components/BootSplash.tsx')
    expect(splash).toContain("import { BrandLogo } from './BrandLogo'")
    expect(splash).toContain('<BrandLogo size={220} />')
    expect(splash).not.toMatch(/<img\s/)
    expect(splash).not.toMatch(/src="\/kronizen-logo\.svg"/)
  })

  it('splash logo box is explicitly sized with aspect-ratio', () => {
    const css = read('src/index.css')
    const bootLogo = css.match(/\.boot-logo \{([^}]*)\}/)?.[1] ?? ''
    expect(bootLogo).toContain('width: min(56vw, 220px)')
    expect(bootLogo).toContain('height: min(56vw, 220px)')
    expect(bootLogo).toContain('aspect-ratio: 1 / 1')
    expect(bootLogo).not.toContain('height: auto')
    expect(css).toContain('.boot-logo .brand-logo')
  })

  it('wordmark, tagline and first-click dismiss timing unchanged', () => {
    const splash = read('src/components/BootSplash.tsx')
    expect(splash).toContain('boot-wordmark">Kronizen<')
    expect(splash).toContain('boot-tagline">Connect. Chat. Share.<')
    expect(splash).toContain('setTimeout(() => setLeaving(true), 1950)')
    expect(splash).toContain('setTimeout(onDone, 2450)')
    expect(splash).toContain("window.addEventListener('pointerdown', dismiss, true)")
    expect(splash).toContain("window.addEventListener('keydown', dismiss, true)")
  })
})
