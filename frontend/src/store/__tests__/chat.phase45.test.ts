/**
 * Phase 45 message speed (frontend):
 * - retryable failures auto-retry with bounded backoff, same client_id
 * - non-retryable 4xx marks failed immediately, no timer
 * - history refetch preserves optimistic temp rows (reconnect backfill)
 * - pending queue persists across refresh (view-once never persists)
 * - attachment preview renders in the optimistic bubble
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  convApi: { markRead: vi.fn(async () => ({})), list: vi.fn() },
  msgApi: {
    send: vi.fn(),
    list: vi.fn(),
    edit: vi.fn(),
    delete: vi.fn(),
    react: vi.fn(),
    removeReaction: vi.fn(),
    search: vi.fn(),
    delivered: vi.fn(),
    read: vi.fn(),
    viewOnce: vi.fn(),
  },
}))

vi.mock('../../services/websocket', () => ({
  default: {
    markRead: vi.fn(),
    delivered: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    send: vi.fn(),
    on: vi.fn(),
    sendTyping: vi.fn(),
  },
}))

import { useChatStore } from '../chat'
import { useAuthStore } from '../auth'
import { msgApi } from '../../services/api'

const CID = 9
const ME = 7

function echo(id: number, content: string, clientId: string | undefined, extra: any = {}) {
  return {
    id, conversation_id: CID, sender_id: ME, sender_username: 'me',
    content, message_type: 'text', created_at: new Date().toISOString(),
    attachments: [], reactions: [], status: 'sent', client_id: clientId, ...extra,
  }
}
function rows() { return useChatStore.getState().messages[CID] || [] }

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem('kb_user', JSON.stringify({ id: ME, username: 'me' }))
  useAuthStore.setState({ user: { id: ME, username: 'me' } as any, token: 'tok' })
  useChatStore.setState({
    conversations: [{ id: CID, unread_count: 0 } as any],
    currentConversationId: CID, messages: {}, hasMore: {},
    loadingMessages: {}, typingUsers: {}, pendingSends: {}, persistedRead: {},
  })
})
afterEach(() => { vi.useRealTimers() })

describe('phase45 send queue', () => {
  it('auto-retries a network failure with backoff, same client_id', async () => {
    vi.useFakeTimers()
    ;(msgApi.send as any)
      .mockRejectedValueOnce(new Error('net down'))
      .mockImplementationOnce(async (_c: number, b: any) => ({ success: true, data: echo(601, 'hi', b.client_id) }))
    const p = useChatStore.getState().sendMessage(CID, 'hi')
    await expect(p).rejects.toThrow()
    expect(rows()[0].status).toBe('sending') // clock while retry scheduled
    const firstClient = (msgApi.send as any).mock.calls[0][1].client_id
    await vi.advanceTimersByTimeAsync(2000)
    expect((msgApi.send as any).mock.calls).toHaveLength(2)
    expect((msgApi.send as any).mock.calls[1][1].client_id).toBe(firstClient)
    expect(rows()).toHaveLength(1)
    expect(rows()[0].id).toBe(601)
    expect(useChatStore.getState().pendingSends).toEqual({})
  })

  it('non-retryable 403 fails immediately with no auto-retry', async () => {
    vi.useFakeTimers()
    const err: any = new Error('forbidden')
    err.response = { status: 403, data: { detail: 'Only admins can send messages in this group' } }
    ;(msgApi.send as any).mockRejectedValueOnce(err)
    await expect(useChatStore.getState().sendMessage(CID, 'hi')).rejects.toThrow()
    expect(rows()[0].status).toBe('failed')
    await vi.advanceTimersByTimeAsync(60000)
    expect((msgApi.send as any).mock.calls).toHaveLength(1)
  })

  it('history refetch preserves sending temp rows, drops reconciled ones', async () => {
    ;(msgApi.send as any).mockImplementationOnce(() => new Promise(() => {})) // hangs
    void useChatStore.getState().sendMessage(CID, 'pending')
    expect(rows()).toHaveLength(1)
    const tempClient = (rows()[0] as any).client_id
    ;(msgApi.list as any).mockResolvedValueOnce({
      success: true,
      data: { messages: [echo(700, 'older', undefined)], has_more: false },
    })
    await useChatStore.getState().fetchMessages(CID)
    expect(rows().map(m => m.id)).toEqual([700, rows()[1].id])
    expect(rows()[1].content).toBe('pending')
    // Server page now carries our client_id -> temp reconciles away.
    ;(msgApi.list as any).mockResolvedValueOnce({
      success: true,
      data: { messages: [echo(700, 'older', undefined), echo(701, 'pending', tempClient)], has_more: false },
    })
    await useChatStore.getState().fetchMessages(CID)
    expect(rows().map(m => m.id)).toEqual([700, 701])
  })

  it('pending queue persists and restores as failed bubble; view-once never persists', async () => {
    const err: any = new Error('forbidden')
    err.response = { status: 403, data: {} }
    ;(msgApi.send as any).mockRejectedValue(err)
    await expect(useChatStore.getState().sendMessage(CID, 'keep me')).rejects.toThrow()
    await expect(
      useChatStore.getState().sendMessage(CID, 'burn me', undefined, undefined, 'text', { view_once: true }),
    ).rejects.toThrow()
    const raw = localStorage.getItem('kb_pending_sends_v1') || ''
    expect(raw).toContain('keep me')
    expect(raw).not.toContain('burn me')
    // Simulate refresh: wipe in-memory state, restore from storage.
    useChatStore.setState({ messages: {}, pendingSends: {} })
    const restored = useChatStore.getState().restorePendingSends()
    expect(restored).toBe(1)
    expect(rows()).toHaveLength(1)
    expect(rows()[0].content).toBe('keep me')
    expect(rows()[0].status).toBe('failed')
    // Idempotent restore
    expect(useChatStore.getState().restorePendingSends()).toBe(0)
  })

  it('attachment preview is in the optimistic bubble before ack', async () => {
    ;(msgApi.send as any).mockImplementationOnce(() => new Promise(() => {}))
    const att = { id: 42, filename: 'a.jpg', mime_type: 'image/jpeg', cloudinary_url: 'https://x/a.jpg' }
    void useChatStore.getState().sendMessage(CID, 'Image', undefined, [42], 'image', { attachments: [att] })
    expect(rows()[0].attachments).toEqual([att])
    expect(rows()[0].status).toBe('sending')
    // Sidebar preview moved instantly too
    const conv = useChatStore.getState().conversations.find(c => c.id === CID) as any
    expect(conv.last_message.content).toBe('Image')
  })
})
