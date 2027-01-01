/**
 * Phase 50 — Settings premium redesign round 2 (VISIBLE).
 * Phase 49 was too subtle for Krishna to see, so this pins the
 * unmissable pieces: profile hero with bird wash, prominent search
 * with quick-jump chips, coloured icon tiles on 68px rows, group
 * subtitles, brand footer + visible log out — plus the dead/fake
 * audit fixes (unused import, duplicated controls de-duplicated).
 * Chat home and Status files are untouched.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const settings = read('src/components/settings/WhatsAppSettings.tsx')
const shared = read('src/components/settings/shared.tsx')
const css = read('src/components/settings/phase50-settings.css')

describe('Phase 50 profile hero', () => {
  it('big hero: bird wash, avatar, handle, edit + share actions', () => {
    expect(settings).toContain("import './phase50-settings.css'")
    expect(settings).toContain('settings50-bird-wash')
    expect(settings).toContain('<BrandLogo size={190} />')
    expect(settings).toContain('settings50-hero-primary')
    expect(settings).toContain("{t('Edit profile')}")
    expect(settings).toContain('settings50-hero-secondary')
    expect(settings).toContain('Share profile')
    expect(css).toContain('.settings13.settings50 .settings13-avatar {\n  width: 84px; height: 84px;')
    expect(css).toContain('font-size: 24px; font-weight: 850')
    expect(css).toContain('border-radius: 28px')
  })

  it('hero chips only show facts that were actually loaded', () => {
    expect(settings).toContain("(user as any)?.email_verified &&")
    expect(settings).toContain("sessionsState === 'ready' && sessions.length > 0")
    expect(settings).toContain("storageState === 'ready' && storage &&")
    expect(settings).toContain('signed-in')
    expect(settings).toContain('MB media')
  })
})

describe('Phase 50 search, groups and rows', () => {
  it('prominent search pill with real quick-jump chips', () => {
    expect(css).toContain('min-height: 58px')
    expect(settings).toContain('settings50-search-icon')
    expect(settings).toContain("jumpToRow('privacy')")
    expect(settings).toContain("jumpToRow('notifications')")
    expect(settings).toContain("jumpToRow('appearance')")
    expect(settings).toContain("jumpToRow('storage')")
    // Jumps clear the search filter first so the target is on screen.
    expect(settings).toContain('const jumpToRow = (id: string) => {\n    setQuery(\'\')')
  })

  it('every group has a subtitle and a count; every row a subtitle', () => {
    for (const sub of [
      'Devices, security and your profile',
      'Who can see you, locks and blocked people',
      'Tones, quiet hours and what alerts you',
      'Theme, wallpaper, text and motion',
      'Lists, broadcasts and chat behaviour',
      'Space used, downloads and cache',
      'Feedback, invites, updates and install',
    ]) expect(settings).toContain(sub)
    expect(settings).toContain('settings13-group-count')
    expect(settings).not.toContain('subtitle: undefined')
    expect(settings).toContain("subtitle: 'English now — more languages coming'")
    expect(settings).toContain("subtitle: 'Share Kronizen with people you know'")
  })

  it('68px rows, coloured tile per row, circled chevron', () => {
    expect(css).toContain('.settings13.settings50 .settings13-row {\n  min-height: 68px;')
    expect(settings).toContain("data-tone={ROW_TONE[r.id] || 'violet'}")
    for (const id of ['linked', 'account', 'privacy', 'notifications', 'appearance',
      'accessibility', 'language', 'chats', 'lists', 'broadcasts', 'storage',
      'parental', 'help', 'invite', 'moderation', 'updates', 'install', 'accounts']) {
      expect(settings).toMatch(new RegExp(`${id}: '(violet|blue|cyan|green|amber|rose|pink|indigo|teal|slate)'`))
    }
    for (const tone of ['violet', 'blue', 'cyan', 'green', 'amber', 'rose', 'pink', 'indigo', 'teal', 'slate']) {
      expect(css).toContain(`.settings13-row-icon[data-tone="${tone}"]`)
    }
    expect(css).toContain('width: 44px; height: 44px; border-radius: 14px; color: #fff;')
    expect(settings).toContain('settings50-chevron-wrap')
    expect(css).toContain('[aria-expanded="true"]::before')
  })

  it('expanded detail is an inset panel; inner rows reach 56px', () => {
    expect(css).toContain('.settings13.settings50 .settings13-detail {')
    expect(css).toContain('.settings13.settings50 .settings-section { min-height: 56px;')
    expect(shared).toContain('Phase 50: readable section titles')
  })

  it('brand footer and a visible, confirmed log out', () => {
    expect(settings).toContain('settings50-footer')
    expect(settings).toContain('Connect. Chat. Share.')
    expect(settings).toContain('className="settings50-logout"')
    expect(settings).toContain("onClick={() => setConfirm('logout')} className=\"settings50-logout\"")
  })
})

describe('Phase 50 dead/fake audit fixes', () => {
  it('unused ChatSettings import is gone', () => {
    expect(settings).not.toContain('ChatSettings')
  })

  it('app lock renders in one place; Account jumps to it', () => {
    expect(settings.match(/<AppLockSettings \/>/g)?.length).toBe(1)
    expect(settings).toContain('Open Privacy → App lock')
  })

  it('media auto-download renders once (Storage), not also in Chats', () => {
    expect(settings.match(/k="media_auto_download"/g)?.length).toBe(1)
    expect(settings).not.toContain('label="Media visibility"')
  })

  it('font size is out of Appearance; Chats/Accessibility say they match', () => {
    expect(shared).not.toContain('k="chat_font_size"')
    expect(shared).toContain('Message font size lives in Chats → Font size.')
    expect(settings).toContain('same setting as Chats → Font size')
  })
})

describe('Phase 50 light/dark and accessibility CSS', () => {
  it('light theme, reduced motion/transparency, contrast, forced colours', () => {
    expect(css).toContain('html[data-theme="light"] .settings13.settings50 .settings13-profile')
    expect(css).toContain('html[data-theme="light"] .settings13.settings50 .settings13-detail')
    expect(css).toContain('@media (prefers-reduced-motion: reduce)')
    expect(css).toContain('@media (prefers-reduced-transparency: reduce)')
    expect(css).toContain('@media (prefers-contrast: more)')
    expect(css).toContain('@media (forced-colors: active)')
    expect(css).toContain('@media (max-width: 430px)')
    expect(css).toContain('@media (max-width: 359px)')
  })

  it('scoped to settings only — no chat-home or Status selectors', () => {
    expect(css).not.toMatch(/^\.(chat|status|kz29|mobile)-/m)
    for (const line of css.split('\n')) {
      if (line.startsWith('.') && line.includes('{')) {
        expect(line).toContain('.settings')
      }
    }
  })
})
