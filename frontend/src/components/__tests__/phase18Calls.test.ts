/**
 * Phase 18 items 2-3: ephemeral in-call chat (1-1 + group) and
 * add-participant / invite. Unit tests for the shared helpers plus
 * source contracts for both call modals and the API client.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  appendCallChat,
  callChatCandidates,
  findGroupConversationId,
  makeCallChatMessage,
  sanitizeCallChatText,
  CALL_CHAT_LABEL,
  CALL_CHAT_MAX_CHARS,
} from '../../utils/calls'

const read = (p: string) => readFileSync(p, 'utf8')
const call = read('src/components/CallModal.tsx')
const groupCall = read('src/components/GroupCallModal.tsx')
const api = read('src/services/api.ts')

describe('call chat text', () => {
  it('trims, caps at the server limit, and rejects empties', () => {
    expect(sanitizeCallChatText('  hi there  ')).toBe('hi there')
    expect(sanitizeCallChatText('   ')).toBeNull()
    expect(sanitizeCallChatText(null)).toBeNull()
    expect(sanitizeCallChatText(42)).toBeNull()
    expect(sanitizeCallChatText('x'.repeat(900))?.length).toBe(CALL_CHAT_MAX_CHARS)
  })

  it('appends with dedupe and a hard cap', () => {
    const a = makeCallChatMessage(1, 'A', 'one', true, 1000)
    const b = makeCallChatMessage(2, 'B', 'two', false, 1001)
    expect(appendCallChat(appendCallChat([], a), a)).toHaveLength(1)
    let list = appendCallChat([], a)
    for (let i = 0; i < 150; i++) {
      list = appendCallChat(list, makeCallChatMessage(2, 'B', `m${i}`, false, 2000 + i))
    }
    expect(list).toHaveLength(100)
    expect(list[list.length - 1].text).toBe('m149')
    expect(b.mine).toBe(false)
  })
})

describe('add-participant candidates', () => {
  const convs = [
    { id: 1, is_group: false, members: [
      { user_id: 10, display_name: 'Me' },
      { user_id: 11, display_name: 'Peer' },
    ] },
    { id: 2, is_group: false, members: [
      { user_id: 10, display_name: 'Me' },
      { user_id: 12, username: 'zoe' },
    ] },
    { id: 3, is_group: true, members: [
      { user_id: 10 }, { user_id: 11, display_name: 'Peer' }, { user_id: 13, display_name: 'Ana' },
    ] },
  ]

  it('dedupes people from loaded conversations, excluding self and the peer', () => {
    const people = callChatCandidates(convs as any, 10, [11])
    expect(people.map((p) => p.id)).toEqual([13, 12]) // Ana before zoe (name sort)
    expect(people[1].name).toBe('zoe')
  })

  it('reuses the smallest group that already has everyone', () => {
    const withBig = [...convs, { id: 4, is_group: true, members: [
      { user_id: 10 }, { user_id: 11 }, { user_id: 13 }, { user_id: 99 },
    ] }]
    expect(findGroupConversationId(withBig as any, [10, 11, 13])).toBe(3)
    expect(findGroupConversationId(convs as any, [10, 11, 12])).toBeNull()
    // 1-1 conversations never count as a group room.
    expect(findGroupConversationId(convs as any, [10, 11])).toBe(3)
  })
})

describe('call modal contracts', () => {
  it('labels chat ephemeral honestly in both modals', () => {
    expect(CALL_CHAT_LABEL).toBe('Call chat — messages disappear when call ends')
    expect(call).toContain('CALL_CHAT_LABEL')
    expect(groupCall).toContain('CallChatPanel')
    expect(call).toContain('call chat disappears when the call ends')
    expect(groupCall).toContain('call chat disappears when the call ends')
  })

  it('relays over the existing socket with the new message types', () => {
    expect(call).toContain("type: 'call.chat'")
    expect(call).toContain("wsService.on('call.chat'")
    expect(groupCall).toContain("type: 'group_call.chat'")
    expect(groupCall).toContain("wsService.on('group_call.chat'")
    // Chat is never persisted through the message API.
    expect(call).not.toContain('msgApi.send(conversationId, {\n          content: text')
  })

  it('validates sender identity client-side too', () => {
    expect(call).toContain('payload.from_user_id !== peerId')
    expect(call).toContain('payload.callId !== callId')
    expect(groupCall).toContain('payload.session_id !== sessionId')
  })

  it('has unread badges, aria-live, 44px targets and Escape-closes-panel', () => {
    for (const src of [call, groupCall]) {
      expect(src).toContain('chatUnread')
      expect(src).toContain('unread')
    }
    expect(call).toContain('aria-live="polite"')
    expect(call).toContain('minHeight: 44')
    expect(call).toContain('usePanelEscape(onClose, true)')
    expect(call).not.toContain('useEscapeKey')
    // Escape must not end the call: no Escape handler calls onEnd/doLeave.
    expect(call).not.toMatch(/Escape[\s\S]{0,80}onEnd/)
    expect(groupCall).not.toMatch(/Escape[\s\S]{0,80}doLeave/)
  })

  it('group invite goes through the member-only invite endpoint', () => {
    expect(api).toContain('/invite')
    expect(groupCall).toContain('groupCallsApi.invite(sessionId, person.id)')
    expect(groupCall).toContain('Only members of this group can join this call')
    expect(groupCall).toContain('In this call')
  })

  it('1-1 add moves to a group call with an honest confirm step', () => {
    expect(call).toContain('findGroupConversationId')
    expect(call).toContain('groupCallsApi.start')
    expect(call).toContain('useGroupCallStore.getState().join')
    expect(call).toContain('This 1-to-1 call ends and a group call starts')
    expect(call).toContain('choose whether to join')
  })
})
