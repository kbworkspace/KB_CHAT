/**
 * Phase 13 — Settings + Profile premium redesign.
 * Grouped calm settings, honest saves, no third-party QR leak,
 * confirmation dialogs for destructive actions.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const css = read('src/index.css')
const block = css.slice(css.indexOf('Phase 13 Settings'))
const settings = read('src/components/settings/WhatsAppSettings.tsx')
const profile = read('src/components/ProfilePanel.tsx')
const qr = read('src/components/QRProfile.tsx')
const shared = read('src/components/settings/shared.tsx')
const privacy = read('src/components/PrivacyCenter.tsx')
const store = read('src/store/settings.ts')
const confirm = read('src/components/ConfirmDialog.tsx')

describe('Phase 13 settings home', () => {
  it('grouped cards with 56px rows, icon chip and chevron', () => {
    for (const g of ['Account', 'Privacy and safety', 'Notifications', 'Appearance and accessibility', 'Chats and media', 'Storage and data', 'Help and about']) {
      expect(settings).toContain(g)
    }
    expect(block).toContain('.settings13-row { width: 100%; min-height: 56px;')
    expect(settings).toContain('settings13-row-icon')
    expect(settings).toContain('settings13-chevron')
    expect(settings).toContain("aria-expanded={mode === 'page' ? isOpen : undefined}") // Phase 50.1: rows expand on their category page
  })

  it('search truly finds settings by title, group and keywords', () => {
    expect(settings).toContain('ROW_KEYWORDS')
    expect(settings).toContain('password passkey security')
    expect(settings).toContain('theme light dark system accent')
    expect(settings).toContain('matching “{query.trim()}”')
    expect(settings).toContain('No settings match')
    expect(settings).toContain("aria-label={t('Search settings')}") // Phase 43 English chrome
  })

  it('compact profile summary card with counters and validation', () => {
    expect(settings).toContain('settings13-profile')
    expect(settings).toContain('{editName.length}/100')
    expect(settings).toContain('{editAbout.length}/140')
    expect(settings).toContain('disabled={savingProfile || !editName.trim()}')
    expect(settings).not.toContain('settings-profile-hero')
  })

  it('loading, error and retry states for sessions, storage, blocked', () => {
    expect(settings).toContain('Loading sessions')
    expect(settings).toContain('Sessions could not be loaded.')
    expect(settings).toContain('Storage could not be measured.')
    expect(settings).toContain('Blocked accounts could not be loaded.')
    expect(settings).toContain('onClick={loadSessions}')
    expect(settings).toContain('onClick={loadStorage}')
    expect(settings).toContain('onClick={loadBlocked}')
  })
})

describe('Phase 13 honest saves', () => {
  it('settings store rolls back server keys and reports failure', () => {
    expect(store).toContain('Promise<boolean>')
    expect(store).toContain('roll the optimistic change back')
    expect(store).toContain('Setting could not be saved')
    expect(store).not.toContain('await settingsApi.update(serverPatch)\n      } catch {}')
  })

  it('profile saves never fake success', () => {
    expect(settings).not.toContain('else setUser({ ...user, display_name:')
    expect(profile).not.toContain('fallback: clear locally')
    expect(profile).toContain('Profile could not be saved')
    expect(profile).toContain('Photo could not be removed')
    expect(privacy).toContain('setSettings(previous)')
    expect(privacy).toContain('could not be saved. It has been put back.')
  })

  it('appearance and device-only settings are labelled honestly', () => {
    expect(shared).toContain('saved on this device only')
    expect(shared).not.toContain('Light mode is not finished yet') // Phase 18 finished it
    expect(shared).toContain('Kronizen asks only when you tap')
  })
})

describe('Phase 13 profile and sharing', () => {
  it('no third-party QR leak; QR generated locally (Phase 17)', () => {
    expect(qr).not.toContain('qrserver')
    expect(qr).not.toContain('create-qr-code')
    expect(qr).not.toContain('A scannable QR code is not available yet.')
    expect(qr).toContain("import('uqr')")
    expect(qr).toContain('aria-label={`QR code for')
    expect(profile).toContain('Share profile link')
    expect(settings).toContain('Share profile link')
    expect(settings).not.toContain('My code')
  })

  it('profile counters, validation, skeleton and save state', () => {
    expect(profile).toContain('{displayName.length}/100')
    expect(profile).toContain('{about.length}/{ABOUT_MAX}')
    expect(profile).toContain('disabled={saving || !dirty || !nameValid}')
    expect(profile).toContain('profile-skeleton')
    expect(profile).toContain('No changes to save')
  })
})

describe('Phase 13 destructive confirmations', () => {
  it('one alertdialog, Cancel first, Escape closes only it', () => {
    expect(confirm).toContain('role="alertdialog"')
    expect(confirm).toContain('autoFocus')
    expect(confirm).toContain('useEscapeKey(onCancel, true)')
    expect(confirm).toContain('useFocusTrap(ref, true)')
  })

  it('logout, clear local data, photo remove use confirmation, no native confirm', () => {
    expect(settings).toContain('title="Clear local data?"')
    expect(settings).toContain('title="Log out other sessions?"')
    expect(profile).toContain('title="Remove profile photo?"')
    expect(profile).toContain('title="Log out of Kronizen?"')
    for (const src of [settings, profile, shared, privacy]) {
      expect(src).not.toContain('confirm(')
      expect(src).not.toContain('window.confirm')
      expect(src).not.toContain('alert(')
    }
  })
})

describe('Phase 13 layout and accessibility CSS', () => {
  it('scoped, narrow-safe, motion/transparency/contrast/forced colours', () => {
    expect(block).toContain('@media (max-width: 430px)')
    expect(block).toContain('@media (max-width: 359px)')
    expect(block).toContain('prefers-reduced-motion: reduce')
    expect(block).toContain('prefers-reduced-transparency: reduce')
    expect(block).toContain('prefers-contrast: more')
    expect(block).toContain('forced-colors: active')
    expect(block).toContain('font-size: 16px')
    expect(block).not.toMatch(/^\\.chat-/m)
    expect(block).not.toMatch(/^\\.ai-/m)
  })

  it('no comment trap in the Phase 13 block', () => {
    const comment = block.slice(0, block.indexOf('*/') + 2)
    expect(comment.slice(2, -2)).not.toContain('*/')
    expect(block).toContain('.settings13-row {')
  })
})
