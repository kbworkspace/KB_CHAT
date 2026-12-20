/**
 * Phase 13.2 — Settings search nested double border.
 * The search wrapper drew a :focus-within ring while the global
 * :focus-visible rule drew a second outline on the inner input.
 * Same shadow-plus-outline pattern existed on other Settings fields.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')

describe('Phase 13.2 Settings search single focus ring', () => {
  it('wrapper ring applies only while the search input is focused', () => {
    expect(css).toContain(
      '.settings13-search:has(> input:focus) { outline: 2px solid var(--focus-ring, var(--accent-primary)); outline-offset: 2px; }',
    )
    expect(css).not.toContain('.settings13-search:focus-within')
  })

  it('inner input does not draw a second global outline', () => {
    expect(css).toContain('.settings13-search input:focus-visible { outline: none !important; }')
    // Channels pattern this mirrors stays intact.
    expect(css).toContain('.channels-search input:focus-visible')
  })

  it('clear button keeps its own ring (no wrapper ring when it has focus)', () => {
    expect(css).not.toContain('.settings13-search button:focus-visible { outline: none')
    expect(css).toContain('.settings13-search button { width: 44px; height: 44px;')
  })

  it('similar Settings fields drop shadow ring, keep one outline', () => {
    expect(css).toContain('.settings13 .auth-input:focus, .settings13 .input:focus,')
    expect(css).toContain('.settings13-detail select:focus { box-shadow: none; }')
  })

  it('increased contrast and forced colours keep a visible single ring', () => {
    expect(css).toContain('.settings13-search:has(> input:focus) { outline-width: 3px; outline-offset: 3px; }')
    expect(css).toContain('.settings13-search:has(> input:focus) { outline: 3px solid Highlight; outline-offset: 2px; }')
  })
})
