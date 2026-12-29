/**
 * Phase 41 contracts: Morning Feather daily prompt card (dismiss for
 * the day, composer prefill) + Paper Plane kind notes (contact picker,
 * reveal-sender consent, anonymous label, reply/thank, honest empty).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  statusKindBadge, groupHasFeather, featherDismissKey, isFeatherDismissed,
  planeSenderLabel, canSendPlane, PLANE_THANKS,
} from '../../utils/status'

const read = (path: string) => readFileSync(path, 'utf8')
const panel = read('src/components/StatusPanel.tsx')
const viewer = read('src/components/StatusViewer.tsx')
const api = read('src/services/api.ts')
const css = read('src/index.css')

describe('Phase 41 utils', () => {
  it('kind badges only for feather/plane', () => {
    expect(statusKindBadge({ kind: 'feather' })).toBe('Morning Feather')
    expect(statusKindBadge({ kind: 'plane' })).toBe('Paper Plane')
    expect(statusKindBadge({ kind: 'regular' })).toBeNull()
    expect(statusKindBadge({})).toBeNull()
    expect(groupHasFeather([{ id: 1, kind: 'regular' }, { id: 2, kind: 'feather' }])).toBe(true)
    expect(groupHasFeather([{ id: 1 }])).toBe(false)
  })

  it('feather dismissal is per-day', () => {
    const store = { getItem: (k: string) => (k === featherDismissKey('2026-12-28') ? '1' : null) }
    expect(isFeatherDismissed(store, '2026-12-28')).toBe(true)
    expect(isFeatherDismissed(store, '2026-12-29')).toBe(false)
    expect(isFeatherDismissed(null, '2026-12-28')).toBe(false)
  })

  it('anonymous planes never guess a sender name', () => {
    expect(planeSenderLabel({ id: 1, note: 'x', reveal_sender: false, sender: null }))
      .toBe('Anonymous friend')
    expect(planeSenderLabel({
      id: 2, note: 'x', reveal_sender: true,
      sender: { user_id: 7, display_name: 'Meera' },
    })).toBe('Meera')
    // Even if a payload somehow carried a sender, hidden consent wins.
    expect(planeSenderLabel({
      id: 3, note: 'x', reveal_sender: false,
      sender: { user_id: 7, display_name: 'Meera' },
    })).toBe('Anonymous friend')
  })

  it('plane send guard + thank set', () => {
    expect(canSendPlane('kind note', 5)).toBe(true)
    expect(canSendPlane('   ', 5)).toBe(false)
    expect(canSendPlane('kind note', null)).toBe(false)
    expect(canSendPlane('x'.repeat(501), 5)).toBe(false)
    expect(PLANE_THANKS.map((t) => t.emoji)).toEqual(['🙏', '❤️', '😊', '👏'])
  })
})

describe('Phase 41 panel + viewer contracts', () => {
  it('feather card: today prompt English only, answer, dismiss, composer prefill', () => {
    expect(panel).toContain('statusApi.featherToday()')
    expect(panel).toContain('today.prompt_en')
    expect(panel).not.toContain('prompt_ta')
    expect(panel).not.toContain('lang="ta"')
    expect(panel).toContain('statusApi.postFeather(text, today.prompt_id, privacy)')
    expect(panel).toContain('featherDismissKey(today.date)')
    expect(panel).toContain('already_answered')
    expect(panel).toContain('Open in composer')
    expect(panel).toContain("fd.append('kind', 'feather')")
    expect(panel).toContain('seed?.content')
  })

  it('paper plane: contacts, reveal consent, inbox reply/thank, honest empty', () => {
    expect(panel).toContain('statusApi.planes()')
    expect(panel).toContain('statusApi.sendPlane(recipientId as number, note.trim(), reveal')
    expect(panel).toContain('Show my name')
    expect(panel).toContain('Anonymous: your name is never shown')
    expect(panel).toContain('statusApi.replyPlane(plane.id, text)')
    expect(panel).toContain('statusApi.thankPlane(plane.id, emoji)')
    expect(panel).toContain('No paper planes yet')
    expect(panel).toContain('planeSenderLabel(plane)')
    expect(panel).toContain("e.key !== 'Escape'")
  })

  it('badges in list and viewer; prompt shown on feather stage', () => {
    expect(panel).toContain('groupHasFeather(g.statuses)')
    expect(panel).toContain('statusKindBadge(s)')
    expect(viewer).toContain('statusKindBadge(cur)')
    expect(viewer).toContain("cur.kind === 'feather' && cur.prompt_text")
  })

  it('api endpoints match backend routes', () => {
    expect(api).toContain("'/api/status/feather/today'")
    expect(api).toContain("'/api/status/feather'")
    expect(api).toContain("'/api/status/paper-plane'")
    expect(api).toContain("'/api/status/paper-planes'")
    expect(api).toContain('/reply`')
    expect(api).toContain('/thank`')
  })

  it('44px touch targets + phone fit in CSS', () => {
    expect(css).toContain('.status-feather41')
    expect(css).toContain('.status-plane-card41')
    expect(css).toContain('width: 44px; height: 44px')
    expect(css).toContain('@media (max-width: 480px)')
  })
})
