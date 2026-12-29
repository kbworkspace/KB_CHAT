import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
const read = (p: string) => readFileSync(p, 'utf8')
describe('phase 44 lightning speed', () => {
  it('splash has no artificial 2.45s wait', () => {
    const s = read('src/components/BootSplash.tsx')
    expect(s).toContain('setTimeout(() => setLeaving(true), 350)')
    expect(s).toContain('setTimeout(onDone, 600)')
    expect(s).not.toContain('1950')
  })
  it('sentry is lazy, not in critical bundle', () => {
    expect(read('src/main.tsx')).not.toContain('@sentry/react')
    expect(read('src/lib/sentry.ts')).toContain("import('@sentry/react')")
  })
  it('boot skips serial /me using refresh user', () => {
    expect(read('src/services/api.ts')).toContain('getLastRefreshUser')
    expect(read('src/store/auth.ts')).toContain('getLastRefreshUser()')
  })
  it('instant paint cache sanitized + per-user', () => {
    const s = read('src/store/chat.ts')
    expect(s).toContain('kb_instant_cache_v1')
    expect(s).toContain('instantBoot.conversations')
    expect(s).toContain("m.is_encrypted ? ''")
    expect(read('src/store/auth.ts')).toContain("removeItem('kb_instant_cache_v1')")
  })
  it('sw shell race 800ms, async font, phone blur cap', () => {
    expect(read('public/app-sw.js')).toContain('resolve(null), 800')
    expect(read('index.html')).toContain('rel="preload" as="style"')
    expect(read('src/phase44.css')).toContain('blur(8px)')
  })
})
