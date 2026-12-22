/**
 * Phase 11.3 — Kryzen AI app-shell height/dock fix.
 * Live desktop 1295×809 showed the AI page taller than the viewport
 * with the composer below the fold. CSS contracts pin the shell:
 * dvh height, header top, conversation-only scroll, dock bottom.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const block = css.slice(css.indexOf('Phase 11.3'), css.indexOf('Phase 20'))
const page = readFileSync(resolve(process.cwd(), 'src/pages/KBAIPage.tsx'), 'utf8')
const panel = readFileSync(resolve(process.cwd(), 'src/components/AgentPanel.tsx'), 'utf8')

describe('Phase 11.3 AI app shell', () => {
  it('page is exactly viewport height, no page-level scroll', () => {
    expect(block).toContain('.ai-page {')
    expect(block).toContain('height: 100vh;')
    expect(block).toContain('height: 100dvh;')
    expect(block).toContain('max-height: 100dvh;')
    expect(block).toContain('overflow: hidden;')
  })

  it('header pinned top, conversation is the only scroll region', () => {
    expect(block).toContain('.ai-header { flex: 0 0 auto; }')
    expect(block).toContain('.ai-scroll-wrap {')
    expect(block).toContain('flex: 1 1 auto;')
    expect(block).toContain('.ai-scroll {')
    expect(block).toContain('min-height: 0;')
    expect(block).toContain('overflow-y: auto;')
    expect(block).toContain('overscroll-behavior: contain;')
    expect(block).toContain('scroll-padding-bottom: 24px;')
    // Structure: header, then scroll region, then composer dock.
    const header = page.indexOf('className="ai-header"')
    const scroll = page.indexOf('className="ai-scroll-wrap"')
    const dock = page.indexOf('className="ai-composer-wrap"')
    expect(header).toBeGreaterThan(-1)
    expect(scroll).toBeGreaterThan(header)
    expect(dock).toBeGreaterThan(scroll)
    // Scroll-to-latest lives inside the scroll wrap, above the dock.
    const scrollBottom = page.indexOf('className="ai-scroll-bottom"')
    expect(scrollBottom).toBeGreaterThan(scroll)
    expect(scrollBottom).toBeLessThan(dock)
    expect(block).toContain('.ai-scroll-bottom { bottom: 12px;')
  })

  it('modes + composer dock pinned bottom with safe-area', () => {
    expect(block).toContain('.ai-composer-wrap {')
    expect(block).toContain('flex: 0 0 auto;')
    expect(block).toContain('padding-bottom: max(12px, env(safe-area-inset-bottom));')
    expect(block).toContain('.ai-textarea { max-height: min(160px, 28dvh);')
    // Counter + hint stay in the dock markup.
    expect(page).toContain('id="kbai-composer-hint"')
    expect(page).toContain('ai-composer-count')
    expect(page).toContain('Enter to send · Shift+Enter for a new line')
  })

  it('short heights compact empty state and dock instead of clipping', () => {
    expect(block).toContain('@media (max-height: 860px)')
    expect(block).toContain('@media (max-height: 620px)')
    expect(block).toContain('padding: clamp(14px, 3.5dvh, 28px) 4px 14px;')
    expect(block).toContain('.ai-composer-hint { margin-top: 4px; }')
    expect(block).toContain('.ai-textarea { max-height: min(96px, 22dvh); }')
  })

  it('AgentPanel cannot grow past its sheet; input stays visible', () => {
    expect(block).toContain('.agent-panel {')
    expect(block).toContain('max-height: 100%;')
    expect(block).toContain('overflow: hidden;')
    expect(block).toContain('.agent-panel > :first-child,')
    expect(block).toContain('.agent-panel > :last-child { flex-shrink: 0; }')
    // Panel message list is its scroll region.
    expect(panel).toContain('className="ai-panel-scroll flex-1 overflow-y-auto p-3 space-y-3 min-h-0"')
    expect(panel).toContain('pb-[max(16px,env(safe-area-inset-bottom))]')
  })

  it('Phase 11.2 polish and 11.1 safety/mobile header preserved', () => {
    expect(css).toContain('Phase 11.2')
    expect(css).toContain('grid-template-columns: repeat(auto-fit, minmax(158px, 1fr));')
    expect(css).toContain('"back face title pill history new"')
    expect(css).toContain('.ai-textarea:focus-visible { outline: none !important; }')
    expect(page).toContain('Delete chat permanently')
  })
})

describe('Phase 11.3 scroll genuinely works (Krishna: cannot scroll down)', () => {
  it('vertical pan explicit on scroll region, messages and cards', () => {
    expect(block).toContain('.ai-page, .ai-scroll, .ai-messages, .ai-suggestion, .ai-panel-scroll {')
    expect(block).toContain('touch-action: pan-y;')
    expect(block).toContain('.ai-panel-scroll {')
    expect(block).toContain('-webkit-overflow-scrolling: touch;')
    expect(panel).toContain('ai-panel-scroll flex-1 overflow-y-auto')
    // No touch-action:none or body scroll lock on the AI surfaces.
    expect(block).not.toContain('touch-action: none')
    expect(page).not.toContain('touch-none')
    expect(panel).not.toContain('touch-none')
  })
})

describe('Phase 11.3 premium redesign', () => {
  it('calm hierarchy: reading column, editorial empty state, card grid', () => {
    expect(block).toContain('.ai-column { max-width: 780px;')
    expect(block).toContain('text-transform: uppercase;')
    expect(block).toContain('font-size: clamp(28px, 5.4vw, 38px);')
    expect(block).toContain('.ai-suggestion {')
    expect(block).toContain('border-radius: 18px;')
    expect(block).toContain('background: rgba(var(--accent-rgb), 0.14);')
    // No loud gradients/glow introduced by the redesign.
    expect(block).not.toContain('linear-gradient')
    expect(block).not.toContain('box-shadow: 0 0')
  })

  it('segmented modes, dock, conversation, history, panel consistency', () => {
    expect(block).toContain('.ai-mode-row {')
    expect(block).toContain('max-width: 420px;')
    expect(block).toContain('.ai-composer {')
    expect(block).toContain('border-radius: 28px;')
    expect(block).toContain('background: rgba(var(--accent-rgb), 0.16);')
    expect(block).toContain('.ai-dialog { border-radius: 28px;')
    expect(block).toContain('.ai-history-main.is-active {')
    expect(block).toContain('.ai-panel-textarea, .ai-panel-input {')
    expect(block).toContain('@media (prefers-reduced-motion: reduce)')
    expect(block).toContain('@media (forced-colors: active)')
  })
})
