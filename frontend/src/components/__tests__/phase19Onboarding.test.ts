/**
 * Phase 19 track C — onboarding checklist + image lazy-loading.
 * Completion logic and per-user localStorage flags are unit-tested;
 * wiring that lives in JSX is asserted from source (repo convention).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  checklistProgress,
  computeChecklistDone,
  dismissChecklist,
  getChecklistFlag,
  isChecklistDismissed,
  setChecklistFlag,
} from '../OnboardingPanel'

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8')
const panel = read('src/components/OnboardingPanel.tsx')
const chatView = read('src/components/ChatView.tsx')
const chatSidebar = read('src/components/ChatSidebar.tsx')

const empty = {
  displayName: null, avatarUrl: null, conversationsCount: 0,
  invited: false, aiTried: false, hasStatus: false,
}

describe('checklist completion (real detection)', () => {
  it('new empty user: 0 of 5', () => {
    const done = computeChecklistDone(empty)
    expect(done).toEqual({ profile: false, invite: false, chat: false, ai: false, status: false })
    expect(checklistProgress(done)).toEqual({ done: 0, total: 5 })
  })

  it('profile needs BOTH photo and name', () => {
    expect(computeChecklistDone({ ...empty, avatarUrl: '/a.jpg' }).profile).toBe(false)
    expect(computeChecklistDone({ ...empty, displayName: 'Alex' }).profile).toBe(false)
    expect(computeChecklistDone({ ...empty, displayName: '  ', avatarUrl: '/a.jpg' }).profile).toBe(false)
    expect(computeChecklistDone({ ...empty, displayName: 'Alex', avatarUrl: '/a.jpg' }).profile).toBe(true)
  })

  it('chat completes from conversations count, flags complete the rest', () => {
    const done = computeChecklistDone({
      displayName: 'Alex', avatarUrl: '/a.jpg', conversationsCount: 2,
      invited: true, aiTried: true, hasStatus: true,
    })
    expect(checklistProgress(done)).toEqual({ done: 5, total: 5 })
    expect(computeChecklistDone({ ...empty, conversationsCount: 1 }).chat).toBe(true)
  })
})

describe('per-user dismissal and flags', () => {
  beforeEach(() => localStorage.clear())

  it('dismissal is per user and never traps a missing user', () => {
    expect(isChecklistDismissed(7)).toBe(false)
    dismissChecklist(7)
    expect(isChecklistDismissed(7)).toBe(true)
    expect(isChecklistDismissed(8)).toBe(false)
    expect(isChecklistDismissed(null)).toBe(true)
    expect(isChecklistDismissed(undefined)).toBe(true)
  })

  it('flags are per user and per flag', () => {
    expect(getChecklistFlag(7, 'aiTried')).toBe(false)
    setChecklistFlag(7, 'aiTried')
    expect(getChecklistFlag(7, 'aiTried')).toBe(true)
    expect(getChecklistFlag(7, 'invited')).toBe(false)
    expect(getChecklistFlag(8, 'aiTried')).toBe(false)
    expect(getChecklistFlag(null, 'aiTried')).toBe(false)
  })
})

describe('checklist wiring (source)', () => {
  it('reuses QRProfile share card for invite and UserSearch for first chat', () => {
    expect(panel).toContain("import QRProfile from './QRProfile'")
    expect(panel).toContain('<QRProfile username={user.username}')
    expect(panel).toContain('<UserSearch onSelect={startChat} />')
  })

  it('profile step uploads a real photo and saves the name', () => {
    expect(panel).toContain('uploadApi.avatar(file)')
    expect(panel).toContain('usersApi.updateMe({ display_name: next })')
  })

  it('AI step flags locally then routes to /ai; status is detected from the server', () => {
    expect(panel).toContain("setChecklistFlag(user.id, 'aiTried')")
    expect(panel).toContain("nav('/ai')")
    expect(panel).toContain('statusApi.my()')
    expect(panel).toContain("setChecklistFlag(user.id, 'statusPosted')")
  })

  it('status step uses optional onOpenStatus, with an honest fallback hint', () => {
    expect(panel).toContain('onOpenStatus?: () => void')
    expect(panel).toContain("window.dispatchEvent(new Event('kb:open-status'))")
    expect(panel).toContain('Open <strong>Status</strong> from the bottom bar')
  })

  it('progress is x of 5 with a progressbar', () => {
    expect(panel).toContain('{progress.done} of {progress.total} done')
    expect(panel).toContain('role="progressbar"')
  })

  it('welcome embedding is empty-only so existing users keep the approved home', () => {
    expect(panel).toContain('if (requireEmpty && (loadingConvs || conversationsCount > 0)) return null')
    expect(chatView).toContain('<OnboardingChecklist')
    expect(chatView).toContain('requireEmpty')
    // Checklist lives in the welcome (no-conversation) branch only.
    const welcome = chatView.slice(chatView.indexOf('Welcome Screen'), chatView.indexOf('Active Conversation'))
    expect(welcome).toContain('OnboardingChecklist')
  })
})

describe('image lazy-loading (ChatView / ChatSidebar only)', () => {
  it('every img in both files is lazy + async-decoded', () => {
    for (const src of [chatView, chatSidebar]) {
      const imgs = src.match(/<img[\s\S]*?\/>/g) || []
      expect(imgs.length).toBeGreaterThan(0)
      for (const img of imgs) {
        expect(img).toContain('loading="lazy"')
        expect(img).toContain('decoding="async"')
      }
    }
  })

  it('does not lazy-load the brand logo', () => {
    expect(chatView).toContain('<BrandLogo size={88} />')
    expect(chatView).not.toMatch(/BrandLogo[^>]*loading/)
  })
})
