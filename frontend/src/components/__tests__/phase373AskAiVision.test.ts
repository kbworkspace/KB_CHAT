import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')

describe('Phase 37.3 Ask AI vision + Details label', () => {
  it('Details label column fits "Dimensions" without overlap', () => {
    const box = src('Lightbox.tsx')
    // w-16 (64px) was narrower than the word Dimensions (~72px),
    // so the label ran under its value on Krishna's phone.
    expect(box).toContain('className="text-white/50 w-24 shrink-0">Dimensions</dt>')
    expect(box).not.toContain('className="text-white/50 w-16 shrink-0"')
  })

  it('Ask AI surfaces the server detail (not-set-up vs retry)', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('e?.response?.data?.detail')
    expect(box).toContain(
      'Kronizen AI could not view this image right now. Please try again.',
    )
  })
})
