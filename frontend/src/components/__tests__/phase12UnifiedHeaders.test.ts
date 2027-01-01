/**
 * Phase 12 — unified compact headers + back/close symbols.
 * Krishna: headers outside Chat/AI reduced/improved; every multiple
 * exit/back symbol transformed into one system.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const css = read('src/index.css')
const block = css.slice(css.indexOf('Phase 12'), css.indexOf('Phase 30')) // Phase 30 scroll section legitimately targets .chat-* panels
const header = read('src/components/PanelHeader.tsx')
const status = read('src/components/StatusPanel.tsx')
const highlights = read('src/components/HighlightsPanel.tsx')
const calls = read('src/components/CallsPanel.tsx')
const communities = read('src/components/CommunitiesPanel.tsx')
const channels = read('src/components/ChannelsPanel.tsx')
const settings = read('src/components/settings/WhatsAppSettings.tsx')
const profile = read('src/components/ProfilePanel.tsx')
const viewer = read('src/components/StatusViewer.tsx')

describe('Phase 12 shared header system', () => {
  it('one slim single-row bar: 54px, safe-area, title one line', () => {
    expect(block).toContain('min-height: 54px;')
    expect(block).toContain('padding: max(5px, env(safe-area-inset-top, 0px)) 10px 5px 12px;')
    expect(block).toContain('.panel-header-title {')
    expect(block).toContain('white-space: nowrap; overflow: hidden; text-overflow: ellipsis;')
    expect(block).toContain('@media (max-width: 430px)')
    expect(block).toContain('@media (max-width: 359px)')
    expect(block).toContain('prefers-reduced-transparency')
    expect(block).toContain('forced-colors: active')
  })

  it('one symbol language: Back arrow vs Close X, same 44px/20px', () => {
    expect(header).toContain("import { ArrowLeft, X } from 'lucide-react'")
    expect(header).toContain('<ArrowLeft className="panel-nav-icon"')
    expect(header).toContain('<X className="panel-nav-icon" strokeWidth={2.25}')
    expect(block).toContain('width: 44px; height: 44px;')
    expect(block).toContain('.panel-nav-icon { width: 20px; height: 20px; stroke-width: 2.25;')
    expect(header).toContain('title={title ?? label}')
  })

  it('Chat and AI headers untouched by Phase 12 selectors', () => {
    expect(block).not.toMatch(/^\.chat-/m)
    expect(block).not.toMatch(/^\.ai-/m)
  })
})

describe('Phase 12 section headers', () => {
  it('Status/Highlights/Calls: slim header, no tall visible subtitle', () => {
    for (const src of [status, highlights, calls]) expect(src).toContain('<PanelHeader')
    expect(status).not.toContain('status-subtitle">Moments')
    expect(highlights).not.toContain('status-subtitle">Statuses')
    expect(calls).not.toContain('calls-subtitle')
    expect(calls).toContain('panel-header-pill')
    expect(status).toContain('<CloseButton label="Close status"')
    expect(highlights).toContain('<CloseButton label="Close highlights"')
    expect(calls).toContain('<CloseButton label="Close calls"')
  })

  it('Communities/Channels home + dialogs use shared header/close', () => {
    expect(communities).toContain('title="Communities"')
    expect(channels).toContain('title="Channels"')
    expect(communities).toContain('<CloseButton label="Close communities"')
    expect(channels).toContain('<CloseButton label="Close channels"')
    expect(communities).toContain('<DialogHeader')
    expect(channels).toContain('<DialogHeader')
    expect(communities).not.toContain('communities-dialog-head')
    expect(channels).not.toContain('channels-dialog-head')
  })

  it('detail views: Back only, never Back + Close duplicate exit', () => {
    expect(communities).toContain('<BackButton label="Back to communities"')
    expect(channels).toContain('<BackButton label="Back to channels"')
    // Exactly one Close communities/channels remains: the home panel.
    expect(communities.match(/CloseButton label="Close communities"/g)).toHaveLength(1)
    expect(channels.match(/CloseButton label="Close channels"/g)).toHaveLength(1)
    expect(communities).not.toContain('communities-detail-head')
    expect(channels).not.toContain('channels-detail-head')
    // Heroes compact with a visible modest name (Phase 12.1).
    expect(communities).toContain('communities-hero-compact')
    expect(channels).toContain('channels-hero-compact')
    expect(communities).toContain('<h1>{c.name}</h1>')
    // Phase 23.1: channels name is the PanelHeader h1 title content.
    expect(channels).toContain('channels-detail-name')
  })

  it('Settings Back only + compact profile hero; Profile cover removed', () => {
    expect(settings).toContain('<BackButton label="Back to chats"')
    expect(settings).toContain("title={activePage ? t(activePage) : t('Settings')}") // Phase 43 English chrome; 50.1 category page title
    expect(settings).toContain('settings13-avatar')
    expect(settings).not.toContain('w-36 h-36')
    expect(profile).toContain('title="Profile"')
    expect(profile).toContain('<CloseButton label="Close profile"')
    expect(profile).not.toContain('profile-cover')
    expect(profile).not.toContain('kryzen-accent-cover')
    // Photo preview: single X, no duplicate bottom Close button.
    expect(profile).toContain('closeLabel="Close photo preview"')
    expect(profile).not.toContain('>Close</button>')
  })

  it('Status viewer close unified overlay symbol', () => {
    expect(viewer).toContain('<CloseButton label="Close status" variant="overlay"')
    expect(viewer).not.toContain('status-viewer-btn')
  })
})
