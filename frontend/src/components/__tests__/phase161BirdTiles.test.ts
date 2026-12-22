/**
 * Phase 16.1 — live re-check fixes: splash shows the Kronizen wordmark
 * + tagline (bird alone read as nameless), and brand "K" tiles on the
 * chat home (desktop rail, welcome header, welcome tile, loading
 * states) use the origami-bird BrandLogo. User avatar initials stay.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8')

describe('Phase 16.1 bird tiles + splash wordmark', () => {
  it('boot splash shows bird, Kronizen wordmark and tagline', () => {
    const splash = read('src/components/BootSplash.tsx')
    expect(splash).toContain('<BrandLogo size={220} />')
    expect(splash).toContain('boot-wordmark">Kronizen<')
    expect(splash).toContain('boot-tagline">Connect. Chat. Share.<')
    const css = read('src/index.css')
    expect(css).toContain('.boot-wordmark')
    expect(css).toContain('.boot-tagline')
  })

  it('no brand K tile remains; bird BrandLogo used at same sizes', () => {
    for (const file of [
      'src/components/MobileNav.tsx',
      'src/components/ChatView.tsx',
      'src/components/LoadingState.tsx',
    ]) {
      const src = read(file)
      expect(src, file).toContain('BrandLogo')
      expect(src, file).not.toMatch(/>\s*K\s*</)
    }
    expect(read('src/components/MobileNav.tsx')).toContain('<BrandLogo size={40} />')
    const chat = read('src/components/ChatView.tsx')
    expect(chat).toContain('<BrandLogo size={88} />')
    expect(chat.match(/<BrandLogo size=\{40\} \/>/g)).toHaveLength(2)
    expect(read('src/components/LoadingState.tsx')).toContain('<BrandLogo size={52} />')
  })

  it('user avatar initials are untouched', () => {
    expect(read('src/components/ChatView.tsx')).toContain(
      "user?.display_name?.[0] || user?.username?.[0] || 'U'",
    )
  })
})
