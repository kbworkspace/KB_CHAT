/**
 * Phase 11.5 — Kryzen AI compact header + dock hint/counter removal.
 * Krishna: "reduce or remove header", then remove the bottom
 * Enter-to-send hint and character counter. Essential controls and
 * honest status stay; decoration and the detail second line go.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const block = css.slice(css.indexOf('Phase 11.5'))
const page = readFileSync(resolve(process.cwd(), 'src/pages/KBAIPage.tsx'), 'utf8')
const panel = readFileSync(
  resolve(process.cwd(), 'src/components/AgentPanel.tsx'),
  'utf8',
)
const header = page.slice(page.indexOf('<header className="ai-header">'), page.indexOf('</header>'))

describe('Phase 11.5 compact AI header', () => {
  it('header is one slim row: no face, no detail second line', () => {
    expect(header).not.toContain('ai-header-face')
    expect(header).not.toContain('ai-subtitle')
    expect(header).toContain('<h1 className="ai-title">Kronizen AI</h1>')
    expect(block).toContain('.ai-header .ai-header-inner {')
    expect(block).toContain('display: flex;')
    expect(block).toContain('min-height: 54px;')
    expect(block).toContain('padding-top: max(5px, env(safe-area-inset-top));')
    expect(block).toContain('.ai-header .ai-title { font-size: 16px; line-height: 1.2; white-space: nowrap; }')
  })

  it('essential 44px controls stay in the row, Clear included', () => {
    for (const cls of ['ai-header-back', 'ai-header-history', 'ai-header-new', 'ai-header-clear']) {
      expect(header).toContain(cls)
    }
    expect(header).toContain('aria-label="Back to chats"')
    expect(header).toContain('aria-label="AI chat history"')
    expect(header).toContain('aria-label="New AI chat"')
    expect(header).toContain('aria-label="Clear chat"')
    expect(header).toContain('title="Clear chat"')
    // Confirmation gate untouched.
    expect(page).toContain('setConfirmClear(true)')
    expect(css).toContain('.ai-icon-button { flex-shrink: 0; width: 44px; height: 44px;')
  })

  it('honest status kept: pill dot/tooltip/aria, detail in empty state + history', () => {
    expect(header).toContain('title={status.detail}')
    expect(header).toContain('aria-label={`${status.pill}. ${status.detail}`}')
    expect(header).toContain('status.pill')
    // Busy feedback survives in the pill.
    expect(header).toContain("'Thinking…'")
    expect(header).toContain("'Searching…'")
    // Model/saved-chat detail moved, not lost.
    expect(page).toContain('{status.detail} AI can make mistakes')
    expect(page).toContain('<p className="ai-note">{status.detail}</p>')
    expect(block).toContain('.ai-header .ai-status-pill::before {')
    expect(block).toContain('.ai-header .ai-status-pill.is-live::before { background: #4cc38a; }')
  })

  it('mobile one row at 320/360/390/412: no squeeze, dot-only pill at 320', () => {
    expect(block).toContain('@media (max-width: 767px)')
    expect(block).toContain('@media (max-width: 430px)')
    expect(block).toContain('@media (max-width: 359px)')
    expect(block).toContain('width: 22px; height: 22px; padding: 0;')
    expect(block).toContain('font-size: 0;')
    expect(block).toContain('white-space: nowrap;')
  })

  it('AgentPanel header compact single row, status kept for AT', () => {
    expect(panel).toContain('ai-panel-header shrink-0 px-2 py-1')
    expect(panel).not.toContain('<AiFace size={32}')
    expect(panel).toContain('Kronizen Assistant')
    expect(panel).toContain('className="sr-only" role="status"')
    expect(block).toContain('.ai-panel-header { min-height: 52px; }')
  })
})

describe('Phase 11.5 dock hint/counter removal', () => {
  it('no always-visible hint/counter row on the AI page', () => {
    expect(page).not.toContain('<p id="kbai-composer-hint" className="ai-composer-hint">')
    expect(page).toContain('<p id="kbai-composer-hint" className="sr-only">')
    expect(page).toContain('aria-describedby="kbai-composer-hint"')
    // Counter only near the limit; maxLength still enforces it.
    expect(page).toContain('{input.length >= limit * 0.9 && (')
    expect(page).toContain('characters left')
    expect(page).toContain('maxLength={limit}')
    // Modes/attach/send untouched.
    expect(page).toContain('ai-mode-row')
    expect(page).toContain('ai-send-button')
  })

  it('same removal in AgentPanel', () => {
    expect(panel).not.toContain('<p id="agent-composer-hint" className="ai-composer-hint">')
    expect(panel).toContain('<p id="agent-composer-hint" className="sr-only">')
    expect(panel).toContain('{input.length >= AI_LIMITS.chat * 0.9 && (')
    expect(panel).toContain('maxLength={AI_LIMITS.chat}')
  })

  it('scroll shell/dock contracts preserved', () => {
    expect(css).toContain('height: 100dvh;')
    expect(css).toContain('touch-action: pan-y;')
    expect(css).toContain('.ai-header { flex: 0 0 auto; }')
  })
})
