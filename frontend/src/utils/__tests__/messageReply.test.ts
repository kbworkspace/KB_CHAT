import { describe, expect, it } from 'vitest'
import {
  canDeleteMessage,
  canEditMessage,
  canReplyToMessage,
  replyTargetForMessage,
} from '../messageReply'

const base = {
  id: 42,
  content: 'Hello there',
  sender_display_name: 'Meera',
  is_deleted: false,
  is_encrypted: false,
  view_once: false,
}

describe('mobile message action eligibility', () => {
  it('allows Reply for visible text and media messages, but not deleted placeholders', () => {
    expect(canReplyToMessage(base)).toBe(true)
    expect(canReplyToMessage({ is_deleted: false })).toBe(true)
    expect(canReplyToMessage({ ...base, is_deleted: true })).toBe(false)
  })

  it('builds the same reply preview used by the desktop/swipe flow', () => {
    expect(replyTargetForMessage(base)).toEqual({ id: 42, content: 'Hello there', sender: 'Meera' })
    expect(replyTargetForMessage({ ...base, is_encrypted: true }).content).toBe('🔒 Encrypted message')
    expect(replyTargetForMessage({ ...base, view_once: true, content: '' }).content).toBe('👁 View-once message')
    expect(replyTargetForMessage({ ...base, sender_display_name: null }).sender).toBe('Unknown')
  })

  it('resolves sender names from members, 1:1 title and own identity', () => {
    const legacy = { ...base, sender_id: 7, sender_display_name: null, sender_username: null }
    expect(replyTargetForMessage(legacy, {
      currentUserId: 1,
      members: [
        { user_id: 1, display_name: 'Krishna' },
        { user_id: 7, display_name: 'Kishore', username: 'kishore' },
      ],
    }).sender).toBe('Kishore')
    expect(replyTargetForMessage(legacy, {
      currentUserId: 1,
      conversationTitle: 'Kishore',
      members: [{ user_id: 1, display_name: 'Krishna' }],
    }).sender).toBe('Kishore')
    expect(replyTargetForMessage({ ...legacy, sender_id: 1 }, {
      currentUserId: 1,
      currentUserName: 'Krishna',
      isGroup: true,
      members: [{ user_id: 1, display_name: 'Krishna' }],
    }).sender).toBe('Krishna')
    expect(replyTargetForMessage({ ...legacy, sender_username: 'kishore' }).sender).toBe('kishore')
  })

  it('only offers Edit/Delete when they can actually run', () => {
    expect(canEditMessage(base, true, false)).toBe(true)
    expect(canEditMessage(base, false, false)).toBe(false)
    expect(canEditMessage(base, true, true)).toBe(false)
    expect(canEditMessage({ ...base, is_encrypted: true }, true, false)).toBe(false)
    expect(canEditMessage({ ...base, view_once: true }, true, false)).toBe(false)
    expect(canEditMessage({ ...base, is_deleted: true }, true, false)).toBe(false)
    expect(canDeleteMessage(base, true)).toBe(true)
    expect(canDeleteMessage({ ...base, is_deleted: true }, true)).toBe(false)
    expect(canDeleteMessage(base, false)).toBe(false)
  })
})
