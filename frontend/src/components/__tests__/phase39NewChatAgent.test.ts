/**
 * Phase 39 frontend: New chat / New group sheet + Kron Agent actions.
 * Pure helpers are exercised for real; wiring is source-contract checked
 * (chat home list must stay untouched, confirm gate must hold).
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
  usersApi: { search: vi.fn() },
  agentApi: {},
}))

import {
  deriveRecentPeople, canCreateGroup, buildGroupPayload, toggleMember, GROUP_ICONS,
} from '../NewChatSheet'

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')
const api = () => readFileSync(join(__dirname, '..', '..', 'services', 'api.ts'), 'utf8')

describe('Phase 39 recent people derivation', () => {
  const convs = [
    { id: 1, is_group: false, title: 'Old', updated_at: '2026-12-01T10:00:00Z',
      members: [{ user_id: 9, display_name: 'Me' }, { user_id: 2, display_name: 'Old', username: 'old', is_online: false }] },
    { id: 2, is_group: true, title: 'Grp', updated_at: '2026-12-27T10:00:00Z',
      members: [{ user_id: 9, display_name: 'Me' }, { user_id: 3, display_name: 'InGroup', username: 'g' }] },
    { id: 3, is_group: false, title: 'Kb', last_message: { created_at: '2026-12-28T09:00:00Z' },
      members: [{ user_id: 9, display_name: 'Me' }, { user_id: 4, display_name: 'Kb', username: 'kb', is_online: true }] },
    { id: 4, is_group: false, title: 'Kb again', updated_at: '2026-12-20T10:00:00Z',
      members: [{ user_id: 9, display_name: 'Me' }, { user_id: 4, display_name: 'Kb', username: 'kb' }] },
  ]

  it('1:1 only, other person, recent first, deduped, self excluded', () => {
    const people = deriveRecentPeople(convs, 9)
    expect(people.map(p => p.id)).toEqual([4, 2])
    expect(people[0]).toMatchObject({ display_name: 'Kb', username: 'kb', is_online: true })
  })

  it('empty/garbage input is safe', () => {
    expect(deriveRecentPeople([], 9)).toEqual([])
    expect(deriveRecentPeople(null as any, 9)).toEqual([])
    expect(deriveRecentPeople([{ is_group: false, members: [] }], 9)).toEqual([])
  })
})

describe('Phase 39 group create rules', () => {
  const kb = { id: 4, display_name: 'Kb', username: 'kb' }
  it('needs a name and at least one member', () => {
    expect(canCreateGroup('', [kb])).toBe(false)
    expect(canCreateGroup('   ', [kb])).toBe(false)
    expect(canCreateGroup('Team', [])).toBe(false)
    expect(canCreateGroup('Team', [kb])).toBe(true)
  })

  it('payload passes description/icon/only_admins_can_send through, omits blanks', () => {
    expect(buildGroupPayload({
      name: '  Team ', members: [kb], description: ' hi ', icon: '🚀', onlyAdminsCanSend: true,
    })).toEqual({
      title: 'Team', member_ids: [4], description: 'hi', icon: '🚀', only_admins_can_send: true,
    })
    expect(buildGroupPayload({ name: 'Team', members: [kb], description: '  ', onlyAdminsCanSend: false }))
      .toEqual({ title: 'Team', member_ids: [4], only_admins_can_send: false })
  })

  it('toggleMember adds then removes', () => {
    expect(toggleMember([], kb)).toEqual([kb])
    expect(toggleMember([kb], kb)).toEqual([])
  })

  it('small emoji icon set', () => {
    expect(GROUP_ICONS.length).toBeGreaterThanOrEqual(6)
    expect(GROUP_ICONS.length).toBeLessThanOrEqual(12)
  })
})

describe('Phase 39 sheet + sidebar wiring (source contract)', () => {
  const sheet = src('NewChatSheet.tsx')
  const sidebar = src('ChatSidebar.tsx')
  const css = src('phase39.css')

  it('tabs, debounced search, skeleton/empty/error+retry, Escape, safe-area', () => {
    expect(sheet).toContain("role=\"tablist\"")
    expect(sheet).toContain('New chat')
    expect(sheet).toContain('New group')
    expect(sheet).toContain('useDebounce(query.trim(), 300)')
    expect(sheet).toContain('usersApi.search(debounced, ctrl.signal)')
    expect(sheet).toContain('kz39-skel')
    expect(sheet).toContain('Search didn')
    expect(sheet).toContain('setRetryTick')
    expect(sheet).toContain('useEscapeKey(onClose, open)')
    expect(css).toContain('env(safe-area-inset-bottom')
    expect(css).toContain('min-height: 44px')
    // light/dark via theme vars, no hard-coded sheet surface
    expect(css).toContain('background: var(--material-sheet)')
    expect(css).toContain('color: var(--text-primary)')
  })

  it('group: multi-select check, removable chips, name/icon/description, permissions, gated create', () => {
    expect(sheet).toContain("aria-checked={checked}")
    expect(sheet).toContain('kz39-chip')
    expect(sheet).toContain('GROUP_ICONS.map')
    expect(sheet).toContain('kz39-group-desc')
    expect(sheet).toContain('Who can send messages')
    expect(sheet).toContain('Admins only')
    expect(sheet).toContain('disabled={!canCreateGroup(groupName, members) || creating}')
    expect(sheet).toContain('Creating group')
    expect(sheet).toContain("toast('Could not create the group")
  })

  it('sidebar opens sheet at tab, keeps ball + kb:new-group, inline blocks gone, list untouched', () => {
    expect(sidebar).toContain("setSheet({ open: true, tab: 'chat' })")
    expect(sidebar).toContain("setSheet({ open: true, tab: 'group' })")
    expect(sidebar).toContain("window.addEventListener('kb:new-group', open)")
    expect(sidebar).toContain('onNewChat={openNewChat}')
    expect(sidebar).toContain('onNewGroup={openNewGroup}')
    expect(sidebar).toContain('<NewChatSheet')
    expect(sidebar).not.toContain('showUserSearch')
    expect(sidebar).not.toContain('showNewGroup')
    expect(sidebar).toContain('<ConversationList')
    // group extras pass through the existing create call
    expect(sidebar).toContain('convApi.create({ is_group: true, ...data })')
    // agent open-chat listener
    expect(sidebar).toContain("window.addEventListener('kb:open-conversation', open)")
  })
})

describe('Phase 39 agent actions (source contract)', () => {
  const panel = src('AgentPanel.tsx')
  const a = api()

  it('api contract endpoints', () => {
    expect(a).toContain("'/api/ai/agent/actions/plan'")
    expect(a).toContain("'/api/ai/agent/actions/execute'")
    expect(a).toContain("'/api/ai/agent/actions/undo'")
    expect(a).toContain("'/api/ai/agent/actions/log'")
    expect(a).toContain('current_conversation_id')
    expect(a).toContain('planAction')
    expect(a).toContain('executeAction')
    expect(a).toContain('undoAction')
    expect(a).toContain('actionLog')
  })

  it('send plans first; chat falls through to existing streaming', () => {
    expect(panel).toContain('agentApi.planAction(')
    expect(panel).toContain("handlePlan((res?.data ?? res) as AgentActionPlan, currentInput)")
    expect(panel).toContain('agentApi.chatStream(')
    expect(panel).toContain('useChatStore.getState().currentConversationId')
  })

  it('confirmation gate: requires_confirmation is not executed until Confirm', () => {
    expect(panel).toContain("state: action.requires_confirmation ? 'pending' : 'executing'")
    expect(panel).toContain('if (!action.requires_confirmation) void executePlanned(action, msgId)')
    expect(panel).toContain('confirmAction')
    expect(panel).toContain('Cancelled — nothing was done.')
    expect(panel).toContain('is-destructive')
  })

  it('answer, clarify candidates, result link + undo, audit log, chips', () => {
    expect(panel).toContain("plan.kind === 'answer'")
    expect(panel).toContain("plan.kind === 'clarify'")
    expect(panel).toContain('chooseCandidate')
    expect(panel).toContain("new CustomEvent('kb:open-conversation'")
    expect(panel).toContain('agentApi.undoAction(card.undo)')
    expect(panel).toContain('Recent agent actions')
    expect(panel).toContain('agentApi.actionLog()')
    expect(panel).toContain("'Send hi to Kb'")
    expect(panel).toContain("'Create a group with Kb'")
    expect(panel).toContain("'Summarize Kb'")
    expect(panel).toContain("'Mute Demo'")
  })
})
