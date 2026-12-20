/**
 * Phase 11.4 — Kryzen AI suggestion wrapping + dock breathing room.
 * Live 1295×809 passed the 11.3 shell but suggestion text broke
 * mid-word and the hint/counter sat tight to the bottom edge.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const block = css.slice(css.indexOf('Phase 11.4'))
const suggestions = readFileSync(
  resolve(process.cwd(), 'src/components/AiSuggestions.tsx'),
  'utf8',
)
const ai = readFileSync(resolve(process.cwd(), 'src/utils/ai.ts'), 'utf8')

describe('Phase 11.4 suggestion wrapping', () => {
  it('cards get real width: two roomy columns or one, never three squeezed', () => {
    expect(block).toContain(
      'grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));',
    )
    expect(block).toContain('.ai-suggestion { min-width: 0; }')
  })

  it('text wraps at word boundaries only; icon/arrow do not squeeze it', () => {
    expect(block).toContain('.ai-suggestion-text {')
    expect(block).toContain('min-width: 0;')
    expect(block).toContain('overflow-wrap: normal;')
    expect(block).toContain('word-break: normal;')
    expect(block).toContain('hyphens: none;')
    expect(block).not.toContain('overflow-wrap: anywhere')
    expect(block).not.toContain('word-break: break-all')
    expect(block).toContain('.ai-suggestion-icon,')
    expect(block).toContain('.ai-suggestion-arrow { flex: 0 0 auto; }')
    // Long labels kept with meaning intact; layout fixes the wrap.
    expect(ai).toContain("'How do I mute notifications?'")
    expect(ai).toContain("'Keyboard shortcuts'")
    expect(suggestions).toContain('className="ai-suggestion-text"')
  })
})

describe('Phase 11.4 dock + scroll clearance', () => {
  it('hint/counter clear of the bottom edge at normal and short heights', () => {
    expect(block).toContain('padding-bottom: max(18px, env(safe-area-inset-bottom));')
    expect(block).toContain('.ai-composer-hint { margin-top: 8px; }')
    expect(block).toContain('@media (max-height: 860px)')
    expect(block).toContain('padding-bottom: max(14px, env(safe-area-inset-bottom));')
    expect(block).toContain('@media (max-height: 620px)')
    expect(block).toContain('padding-bottom: max(12px, env(safe-area-inset-bottom));')
  })

  it('last cards/disclaimer/messages clear the dock when scrolled to end', () => {
    expect(block).toContain('.ai-scroll { scroll-padding-bottom: 48px; }')
    expect(block).toContain('.ai-empty { padding-bottom: 40px; }')
    expect(block).toContain('.ai-messages { padding-bottom: 40px; }')
    expect(block).toContain('.ai-panel-scroll { scroll-padding-bottom: 32px; }')
  })

  it('Phase 11.3 shell/scroll contracts preserved', () => {
    expect(css).toContain('height: 100dvh;')
    expect(css).toContain('touch-action: pan-y;')
    expect(css).toContain('.ai-composer-wrap {')
    expect(css).toContain('flex: 0 0 auto;')
  })
})
