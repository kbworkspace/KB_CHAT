/**
 * Phase 12.1 — header stacking fix.
 * Root cause: the Phase 12 CSS comment contained a star-slash
 * sequence (a class glob) that closed the comment early. The leaked
 * prose merged with the .panel-header selector, making the whole
 * rule invalid, so headers rendered as plain block and stacked
 * vertically live (title, then actions below at the left edge),
 * while later rules (nav buttons, dialog heads) still applied.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { PanelHeader, BackButton, CloseButton } from '../PanelHeader'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const css = read('src/index.css')
const block = css.slice(css.indexOf('Phase 12'))
const channels = read('src/components/ChannelsPanel.tsx')
const communities = read('src/components/CommunitiesPanel.tsx')

describe('Phase 12.1 comment-leak guard', () => {
  it('no star-slash sequence hides inside CSS comments', () => {
    // A glob like .foo-* immediately followed by / closes a comment.
    expect(css).not.toMatch(/-\*\//)
  })

  it('.panel-header rule is a clean selector, not leaked prose', () => {
    // Strip comments the way a CSS parser does; the first rule after
    // the Phase 12 banner must be exactly .panel-header.
    const stripped = css.slice(css.indexOf('/* Phase 12')).replace(/\/\*[\s\S]*?\*\//g, '')
    expect(stripped.trimStart().startsWith('.panel-header {')).toBe(true)
  })
})

describe('Phase 12.1 one-row geometry contracts', () => {
  it('header is an explicit non-wrapping full-width row', () => {
    expect(block).toContain('display: flex; flex-direction: row; flex-wrap: nowrap;')
    expect(block).toContain('width: 100%; box-sizing: border-box;')
    expect(block).toContain('min-height: 54px;')
  })

  it('actions group sits right on the same row', () => {
    expect(block).toContain('.panel-header-actions {')
    expect(block).toContain('margin-left: auto;')
    expect(block).toContain('.panel-header-actions > * { flex: 0 0 auto; }')
    expect(block).toContain('.panel-header-text { flex: 1 1 auto; min-width: 0; }')
  })

  it('close X is a clear, unclipped icon', () => {
    expect(block).toContain('.panel-nav-icon { width: 20px; height: 20px; stroke-width: 2.25;')
    expect(block).toContain('display: block; overflow: visible;')
  })

  it('detail hero names are visible, compact, not sr-only', () => {
    // Phase 23.1: channel name + real follower count live in the
    // PanelHeader title (rendered as the h1), visible like the
    // screenshot header; communities keep their hero h1.
    expect(channels).toContain('channels-detail-name')
    expect(channels).toContain("compactPlural(c.follower_count, 'follower')")
    expect(communities).toContain('<h1>{c.name}</h1>')
    expect(channels).not.toContain('<h1 className="sr-only">{c.name}</h1>')
    expect(communities).not.toContain('<h1 className="sr-only">{c.name}</h1>')
    expect(block).toContain('.channels-hero-compact .channels-hero-text h1,')
    expect(block).toContain('font-size: 16.5px;')
  })

  it('renders leading, title and actions as one header row', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        React.createElement(PanelHeader, {
          title: 'Channels',
          leading: React.createElement(BackButton, { label: 'Back to channels' }),
          actions: React.createElement(CloseButton, { label: 'Close channels' }),
        }),
      )
    })
    const header = host.querySelector('header.panel-header')
    expect(header).not.toBeNull()
    const kids = Array.from(header!.children).map((el) => el.className)
    expect(kids[0]).toContain('panel-nav-btn')
    expect(kids[1]).toContain('panel-header-text')
    expect(kids[2]).toContain('panel-header-actions')
    expect(header!.querySelector('.panel-header-actions .panel-nav-btn')).not.toBeNull()
    act(() => root.unmount())
    host.remove()
  })
})
