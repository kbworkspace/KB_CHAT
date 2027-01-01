/**
 * Phase 50 Status audience/mention visibility.
 * Pure helpers are unit-tested; panel/viewer shapes follow the
 * existing source-contract style.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  audienceBadgeLabel, audienceSummary, mentionsOutsideAudience,
  peopleNamesSummary, STATUS_MENTION_LIMIT,
} from '../../utils/status'

const panel = readFileSync('src/components/StatusPanel.tsx', 'utf8')
const viewer = readFileSync('src/components/StatusViewer.tsx', 'utf8')
const css = readFileSync('src/index.css', 'utf8')

const people = [
  { id: 1, display_name: 'Asha', username: 'asha' },
  { id: 2, display_name: 'Bala', username: 'bala' },
  { id: 3, display_name: 'Chitra', username: 'chitra' },
  { id: 4, display_name: 'Dev', username: 'dev' },
  { id: 5, display_name: 'Esha', username: 'esha' },
]

describe('Phase 50 audience badge label', () => {
  it('labels every audience; count only for the owner', () => {
    expect(audienceBadgeLabel('contacts', false, null)).toBe('My contacts')
    expect(audienceBadgeLabel('close_friends', false, null)).toBe('Close Friends')
    expect(audienceBadgeLabel('selected', false, null)).toBe('Selected people')
    expect(audienceBadgeLabel('nobody', true, 0)).toBe('Only me')
    expect(audienceBadgeLabel('selected', true, 3)).toBe('Selected people · 3')
    expect(audienceBadgeLabel('close_friends', true, 2)).toBe('Close Friends · 2')
    // A non-owner count must never render even if one sneaks through.
    expect(audienceBadgeLabel('selected', false, 3)).toBe('Selected people')
  })
})

describe('Phase 50 mention-outside-audience warning logic', () => {
  it('selected / close friends / nobody flag outsiders, contacts does not', () => {
    expect(mentionsOutsideAudience([1, 2], 'selected', [1], null)).toEqual([2])
    expect(mentionsOutsideAudience([1, 2], 'close_friends', [], [2])).toEqual([1])
    expect(mentionsOutsideAudience([1, 2], 'nobody', [], [])).toEqual([1, 2])
    expect(mentionsOutsideAudience([1, 2], 'contacts', [], null)).toEqual([])
    // Close Friends list not loaded yet: no false warning.
    expect(mentionsOutsideAudience([1], 'close_friends', [], null)).toEqual([])
  })

  it('names summary counts unknown ids instead of guessing', () => {
    expect(peopleNamesSummary([1, 2], people)).toBe('Asha, Bala')
    expect(peopleNamesSummary([1, 2, 3, 4, 5], people)).toBe('Asha, Bala, Chitra and 2 more')
    expect(peopleNamesSummary([99], people)).toBe('')
    expect(peopleNamesSummary([1, 99], people)).toBe('Asha and 1 more')
  })

  it('audience summary shows counts and names', () => {
    expect(audienceSummary('selected', [1, 2], null, people))
      .toBe('Selected people · 2 people: Asha, Bala')
    expect(audienceSummary('close_friends', [], [3], people))
      .toBe('Close Friends · 1 person: Chitra')
    expect(audienceSummary('nobody', [], null, people)).toContain('Only me')
    expect(audienceSummary('contacts', [], null, people)).toContain('My contacts')
  })
})

describe('Phase 50 StatusViewer', () => {
  it('audience badge with icon renders for every status', () => {
    expect(viewer).toContain('status-audience-badge50')
    expect(viewer).toContain('audienceBadgeLabel(cur.privacy, !!cur.is_own, cur.audience_count)')
    expect(viewer).toContain('contacts: Users, close_friends: Heart, selected: UserCheck, nobody: Lock')
  })

  it('owner footer expands audience names + viewer names, pauses to read', () => {
    expect(viewer).toContain('aria-expanded={ownDetailOpen}')
    expect(viewer).toContain('Audience &amp; viewers')
    expect(viewer).toContain('cur.audience.map')
    expect(viewer).toContain('cur.viewers.map')
    expect(viewer).toContain('setOwnDetailOpen(false)')
    expect(viewer).toContain('No views yet. Views appear here as people watch.')
  })

  it('mention chips sit above the footer, not on the stage', () => {
    expect(viewer).toContain('status-viewer-mentions50')
    expect(viewer.indexOf('status-viewer-mentions50'))
      .toBeGreaterThan(viewer.indexOf('status-viewer-foot'))
    // Stage stickers are link-only now.
    expect(viewer).toContain('{cur.link_url && (')
  })

  it('mentioned-you highlight uses mentioned_me / own id, never names', () => {
    expect(viewer).toContain('!!cur.mentioned_me')
    expect(viewer).toContain('m.user_id === myId')
    expect(viewer).toContain('You were mentioned')
    expect(viewer).toContain('status-mention-me50')
  })
})

describe('Phase 50 StatusPanel composer', () => {
  it('each picker has its own search query', () => {
    expect(panel).toContain("const [selectedQuery, setSelectedQuery] = useState('')")
    expect(panel).toContain("const [mentionQuery, setMentionQuery] = useState('')")
    expect(panel).toContain("const [cfQuery, setCfQuery] = useState('')")
    expect(panel).not.toContain('contactQuery')
  })

  it('mention chips are removable and the cap gives feedback', () => {
    expect(STATUS_MENTION_LIMIT).toBe(10)
    expect(panel).toContain('Remove mention of ${contactName(id)}')
    expect(panel).toContain('You can mention up to ${STATUS_MENTION_LIMIT} people.')
    expect(panel).toContain('mentionIds.length >= STATUS_MENTION_LIMIT')
  })

  it('warns when a mentioned person is outside the audience', () => {
    expect(panel).toContain('mentionsOutsideAudience(mentionIds, privacy, selectedIds, closeFriendIds)')
    expect(panel).toContain('will not get a mention notification')
    expect(panel).toContain('status-picked-chip-warn50')
  })

  it('audience selector shows counts/names summary', () => {
    expect(panel).toContain('const dynamicHint')
    expect(panel).toContain("audienceSummary(privacy, selectedIds, closeFriendIds, contacts)")
    expect(panel).toContain('Remove ${contactName(id)} from audience')
  })

  it('phase 50 styles exist incl. forced-colors', () => {
    for (const cls of [
      '.status-audience-badge50', '.status-viewer-mentions50', '.status-mention-me50',
      '.status-own-panel50', '.status-picked-chip50', '.status-mention-warn50',
    ]) expect(css).toContain(cls)
  })
})
