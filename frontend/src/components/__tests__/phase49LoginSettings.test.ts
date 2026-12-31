/**
 * Phase 49 (local) — LoginPage hardcoded-dark leftovers in light theme
 * (marquee pills, divider patch, passkey/deactivated buttons, demo chat,
 * caps-lock + trust icons, pastel gradient headline/logo/caret), the
 * Settings broadcast fieldStyle tokenised, and the remaining sub-44px
 * targets in Login/Settings only. Chat home, pickers and Admin are
 * untouched; the desktop showcase stays white-on-accent in both themes
 * (its cover gradient is darkened in both).
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const login = read('src/pages/LoginPage.tsx')
const css = read('src/index.css')
const settings = read('src/components/settings/WhatsAppSettings.tsx')
const feedback = read('src/components/settings/FeedbackForm.tsx')
const firebaseAuth = read('src/components/FirebaseAuth.tsx')
const appeal = read('src/components/DeactivatedAppeal.tsx')

describe('Phase 49 Login light contrast', () => {
  it('marquee pills use theme tokens, not white-on-white', () => {
    expect(login).toContain(
      'rounded-full bg-[var(--material-control)] border border-[var(--k-border)] text-[11px] text-muted-foreground',
    )
    expect(login).not.toContain('bg-white/5 border border-white/10 text-[11px] text-white/70')
  })

  it('divider has no hardcoded dark label patch', () => {
    expect(login).not.toContain('#0d0d1c')
    expect(login).toContain('flex-1 border-t border-[var(--k-border)]')
    expect(login).toContain('>or continue with</span>')
  })

  it('passkey + deactivated buttons are tokenised and 44px', () => {
    expect(
      login.match(
        /min-h-\[44px\] py-3 rounded-2xl border border-\[var\(--k-border\)\] bg-\[var\(--material-control\)\] hover:bg-\[var\(--material-control-hover\)\]/g,
      )?.length,
    ).toBe(2)
    expect(login).not.toContain('border-white/15 bg-white/5')
  })

  it('demo chat, caps-lock and trust icons follow the theme', () => {
    expect(login).not.toContain('bg-black/30')
    expect(login).toContain('bg-[var(--material-card)] border border-[var(--k-border)]')
    expect(login).toContain('placeholder:text-muted-foreground')
    expect(login).not.toContain('placeholder:text-white/60')
    expect(login).toContain('text-xs text-[var(--warning)]')
    expect(login).not.toContain('text-amber-300')
    expect(login).toContain('text-[var(--success)]')
    expect(login).toContain('text-[var(--accent-tertiary)]')
  })

  it('pastel gradient headline/logo/caret deepen in light only (Login-scoped)', () => {
    expect(css).toContain(
      'html[data-theme="light"] .auth-stage .auth-gradient-word {\n  background-image: linear-gradient(90deg, #6d28d9, #a21caf, #0e7490, #6d28d9);',
    )
    expect(css).toContain('html[data-theme="light"] .auth-stage .landing-hero-title {')
    expect(css).toContain('html[data-theme="light"] .auth-stage .auth-caret { background: #0e7490;')
    // Dark gradient untouched.
    expect(css).toContain('background: linear-gradient(90deg, #c4b5fd, #f0abfc, #67e8f9, #c4b5fd);')
  })

  it('desktop showcase stays white over the dark accent cover', () => {
    expect(login).toContain('kryzen-accent-cover opacity-55')
    expect(login).toContain('text-[11px] font-semibold text-white/75')
  })
})

describe('Phase 49 Settings fieldStyle', () => {
  it('broadcast fields use theme tokens, no hardcoded dark navy', () => {
    expect(settings).toContain("background: 'var(--bg-tertiary)'")
    expect(settings).toContain("borderColor: 'var(--k-border)'")
    expect(settings).toContain("color: 'var(--text-primary)'")
    expect(settings).toContain("caretColor: 'var(--text-primary)'")
    expect(settings).not.toContain('rgba(20,20,42,0.9)')
    expect(settings).not.toContain("'#f0f0ff'")
    // Still applied to all three broadcast fields.
    expect(settings.match(/style=\{fieldStyle\}/g)?.length).toBe(3)
  })
})

describe('Phase 49 remaining sub-44px targets (Login/Settings)', () => {
  it('Login logo, Google and redirect-fallback buttons reach 44px', () => {
    expect(login).toContain('auth-form-entrance inline-flex min-h-[44px] items-center gap-3')
    expect(firebaseAuth).toContain('auth-google-btn w-full min-h-[44px] py-3')
    expect(firebaseAuth).toContain('w-full min-h-[44px] py-2.5 rounded-xl text-xs')
  })

  it('deactivated appeal mailto link and email field reach 44px', () => {
    expect(appeal).toContain('inline-flex min-h-[44px] items-center gap-1.5 text-xs')
    expect(appeal).toContain('min-h-[44px] mt-1.5 px-3 py-2.5 outline-none text-base')
  })

  it('Settings restore-file label (not a button) reaches 44px', () => {
    expect(settings).toContain(
      'flex-1 min-h-[44px] flex items-center justify-center py-2 rounded-xl bg-background border border-[var(--k-border)]',
    )
  })

  it('feedback screenshot-remove button is a 44px target', () => {
    expect(feedback).toContain('absolute top-1 right-1 touch-44 p-1 rounded-full')
    expect(css).toContain('.touch-44 {\n  min-width: 44px;\n  min-height: 44px;')
  })

  it('settings detail buttons, toggles and nav buttons keep their 44px floors', () => {
    expect(css).toContain('.settings13-detail button:not(.settings-accent-dot) { min-height: 44px; }')
    expect(css).toMatch(/\.settings-toggle \{\n  width: 52px;\n  height: 44px;/)
    expect(css).toContain('.panel-nav-btn {\n  width: 44px; height: 44px;')
  })
})

import { settingsSearchMatches } from '../../utils/settingsSearch'

const shared = read('src/components/settings/shared.tsx')
const privacyCenter = read('src/components/PrivacyCenter.tsx')
const security = read('src/components/settings/SecurityAlerts.tsx')
const passkeys = read('src/components/settings/PasskeySettings.tsx')
const settingsStore = read('src/store/settings.ts')
const wallpapers = read('src/utils/wallpapers.ts')

describe('Phase 49 Settings full fix', () => {
  it('locked chats list real chat ids, unlock is confirmed Cancel-first', () => {
    expect(settings).toContain('const ids = lockedIds || []')
    expect(settings).not.toContain('Object.keys(lockedIds')
    expect(settings).toContain('title="Remove chat lock?"')
    expect(settings).toContain('onCancel={() => setConfirmId(null)}')
  })

  it('no fake-empty: contacts/communities/broadcasts/build-info error with retry', () => {
    expect(settings.match(/Contacts could not be loaded\./g)?.length).toBe(2)
    expect(settings).toContain('Communities could not be loaded.</p><button type="button" onClick={load}>Try again</button>')
    expect(settings).toContain('Broadcast lists could not be loaded.</p><button type="button" onClick={load}>Try again</button>')
    expect(settings).toContain('App info could not be loaded.')
    expect(settings).toContain('Version info could not be loaded.')
    expect(settings).not.toContain('Close and reopen Settings to try again')
  })

  it('confirmations: restore + single-session confirmed, failures close the dialog', () => {
    expect(settings).toContain('title="Restore this backup?"')
    expect(settings).toContain('title="Log out this session?"')
    expect(settings).toContain('setDeleteId(null); setMsg(r.message')
    expect(passkeys).toContain('setRemoveId(null); setMsg(r.message')
    // Logout-others closes either way so the result is visible.
    expect(settings).toContain('// Close either way: the result message lives behind the dialog.')
  })

  it('search terms are word prefixes, not substrings', () => {
    expect(settingsSearchMatches('ai', ['Appearance', 'ai model theme'])).toBe(true)
    expect(settingsSearchMatches('ai', ['Help', 'available email'])).toBe(false)
    expect(settingsSearchMatches('pin', ['Privacy', 'app lock pin'])).toBe(true)
    expect(settingsSearchMatches('pin', ['Chats', 'typing indicators'])).toBe(false)
    expect(settingsSearchMatches('notif', ['Notifications'])).toBe(true)
    expect(settingsSearchMatches('group notifications', ['Notifications', 'group tones'])).toBe(true)
  })

  it('server null timer/visibility wins over stale local cache', () => {
    expect(settingsStore).toContain("k === 'default_disappearing'")
    expect(settingsStore).toContain('nullIsValue')
  })

  it('Privacy Center syncs shared keys into the Settings store, toggle paints', () => {
    expect(privacyCenter).toContain('syncFromServer({ [key]: value }')
    expect(privacyCenter).toContain("value ? 'bg-primary' : 'bg-gray-500'")
    expect(privacyCenter).not.toContain('bg-[var(--primary)]')
    expect(settingsStore).toContain('syncFromServer: (patch) => {')
  })

  it('Magic theme success is honest (toast/auto only after a saved pack)', () => {
    expect(shared).toContain('const saved = await update({ theme: pick.theme')
    expect(shared).toContain('if (saved) toast(`Theme: ${pick.label}`, \'success\')')
    expect(shared).toContain('if (!applied) {')
    expect(wallpapers).toContain('if (saved === false) return false')
  })

  it('app-lock change/disable/remove prove the current PIN first', () => {
    expect(shared).toContain('if (hasPin && !(await verifyPin(currentPin)))')
    expect(shared).toContain("startPinAction('disable')")
    expect(shared).toContain("startPinAction('remove')")
    expect(shared).toContain('aria-label="Current app lock PIN"')
  })

  it('security mark-seen failure is shown, colours are theme tokens', () => {
    expect(security).toContain('Could not mark sign-ins as seen. Try again.')
    expect(security).toContain('text-[var(--warning)]')
    expect(settings).toContain('text-[var(--success)]')
    expect(settings).toContain('text-[var(--error)]')
    expect(settings).not.toContain('var(--k-primary)')
    expect(shared).not.toContain('var(--k-primary)')
  })

  it('premium calm materials + phone scroll-into-view, reduced-motion safe', () => {
    expect(css).toContain('linear-gradient(135deg, var(--accent-subtle')
    expect(css).toContain('.settings13-card { overflow: hidden;')
    expect(css).toContain('box-shadow: var(--shadow-sm); }')
    expect(css).toContain('@keyframes settings13DetailIn')
    expect(css).toContain('.settings13-detail { animation: none; }')
    expect(css).toContain('.settings13-error { margin-top: 5px; font-size: 12.5px; color: var(--error, #ef4444); }')
    expect(settings).toContain('scrollIntoView({')
    expect(settings).toContain("prefers-reduced-motion: reduce")
  })

  it('storage sizes never render NaN', () => {
    expect(settings).toContain('(Number(storage.total) || 0)')
    expect(settings).not.toContain('(storage.images/1024/1024)')
  })
})
