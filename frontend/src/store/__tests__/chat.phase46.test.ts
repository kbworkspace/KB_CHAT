/**
 * Phase 46 message speed (frontend): plain text goes over the live
 * WebSocket (message.send -> message.ack reconciles the optimistic
 * bubble), with HTTP fallback — same client_id — on disconnect, ack
 * timeout, socket drop, or retryable error. Non-retryable WS errors
 * fail the bubble; attachments/view-once stay on HTTP.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  convApi: { markRead: vi.fn(async () => ({})), list: vi.fn() },
  msgApi: {
    send: vi.fn(), list: vi.fn(), edit: vi.fn(), delete: vi.fn(),
    react: vi.fn(), search: vi.fn(), delivered: vi.fn(),
  },
}))

// Controllable fake socket: handler registry + connected flag.
const wsFake = vi.hoisted(() => {
  const handlers = new Map<string, Set<(p: any) => void>>()
  return {
    handlers,
    connected: true,
    sent: [] as any[],
    emit(type: string, payload: any) {
      handlers.get(type)?.forEach((h) => h(payload))
    },
    reset() {
      handlers.clear()
      this.connected = true
      this.sent = []
    },
  }
})

vi.mock('../../services/websocket', () => ({
  default: {
    markRead: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    sendTyping: vi.fn(),
    isConnected: () => wsFake.connected,
    send: (obj: any) => {
      if (!wsFake.connected) return false
      wsFake.sent.push(obj)
      return true
    },
    on: (type: string, handler: (p: any) => void) => {
      if (!wsFake.handlers.has(type)) wsFake.handlers.set(type, new Set())
      wsFake.handlers.get(type)!.add(handler)
      return () => wsFake.handlers.get(type)?.delete(handler)
    },
  },
}))

import { useChatStore, WS_ACK_TIMEOUT_MS } from '../chat'
import { useAuthStore } from '../auth'
import { msgApi } from '../../services/api'

const CID = 9
const ME = 7

function echo(id: number, content: string, clientId: string | undefined) {
  return {
    id, conversation_id: CID, sender_id: ME, sender_username: 'me',
    content, message_type: 'text', created_at: new Date().toISOString(),
    attachments: [], reactions: [], status: 'sent', client_id: clientId,
  }
}
function rows() { return useChatStore.getState().messages[CID] || [] }

beforeEach(() => {
  vi.clearAllMocks()
  wsFake.reset()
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

describe('phase46 websocket send', () => {
  it('sends text over WS, ack reconciles temp -> server id, no HTTP', async () => {
    const p = useChatStore.getState().sendMessage(CID, 'hello ws')
    // Optimistic bubble + clock tick are instant, before any ack.
    expect(rows()).toHaveLength(1)
    expect(rows()[0].id).toBeLessThan(0)
    expect(rows()[0].status).toBe('sending')
    expect(wsFake.sent).toHaveLength(1)
    const frame = wsFake.sent[0]
    expect(frame.type).toBe('message.send')
    expect(frame.conversation_id).toBe(CID)
    expect(frame.content).toBe('hello ws')
    expect(frame.client_id).toBe((rows()[0] as any).client_id)
    expect(frame.payload.client_id).toBe(frame.client_id)
    expect(msgApi.send).not.toHaveBeenCalled()

    wsFake.emit('message.ack', { client_id: frame.client_id, message: echo(901, 'hello ws', frame.client_id) })
    await p
    expect(rows()).toHaveLength(1)
    expect(rows()[0].id).toBe(901)
    expect(rows()[0].status).toBe('sent')
    expect(useChatStore.getState().pendingSends).toEqual({})
    expect(msgApi.send).not.toHaveBeenCalled()
  })

  it('ack timeout falls back to HTTP with the same client_id', async () => {
    vi.useFakeTimers()
    ;(msgApi.send as any).mockImplementation(async (_c: number, b: any) => ({
      success: true, data: echo(902, 'slow ack', b.client_id),
    }))
    const p = useChatStore.getState().sendMessage(CID, 'slow ack')
    const clientId = wsFake.sent[0].client_id
    await vi.advanceTimersByTimeAsync(WS_ACK_TIMEOUT_MS)
    await p
    expect((msgApi.send as any).mock.calls).toHaveLength(1)
    expect((msgApi.send as any).mock.calls[0][1].client_id).toBe(clientId)
    expect(rows()).toHaveLength(1)
    expect(rows()[0].id).toBe(902)
  })

  it('disconnected socket goes straight to HTTP, no WS frame', async () => {
    wsFake.connected = false
    ;(msgApi.send as any).mockImplementation(async (_c: number, b: any) => ({
      success: true, data: echo(903, 'offline-ish', b.client_id),
    }))
    await useChatStore.getState().sendMessage(CID, 'offline-ish')
    expect(wsFake.sent).toHaveLength(0)
    expect((msgApi.send as any).mock.calls).toHaveLength(1)
    expect(rows()[0].id).toBe(903)
  })

  it('retryable WS error falls back to HTTP with the same client_id', async () => {
    ;(msgApi.send as any).mockImplementation(async (_c: number, b: any) => ({
      success: true, data: echo(904, 'retry me', b.client_id),
    }))
    const p = useChatStore.getState().sendMessage(CID, 'retry me')
    const clientId = wsFake.sent[0].client_id
    wsFake.emit('message.error', { client_id: clientId, error: 'db busy', retryable: true })
    await p
    expect((msgApi.send as any).mock.calls[0][1].client_id).toBe(clientId)
    expect(rows()[0].id).toBe(904)
  })

  it('socket drop mid-flight falls back to HTTP immediately', async () => {
    ;(msgApi.send as any).mockImplementation(async (_c: number, b: any) => ({
      success: true, data: echo(905, 'dropped', b.client_id),
    }))
    const p = useChatStore.getState().sendMessage(CID, 'dropped')
    wsFake.emit('_close', {})
    await p
    expect((msgApi.send as any).mock.calls).toHaveLength(1)
    expect(rows()[0].id).toBe(905)
  })

  it('non-retryable WS error fails the bubble, no HTTP, no auto-retry', async () => {
    vi.useFakeTimers()
    const p = useChatStore.getState().sendMessage(CID, 'admins only')
    const clientId = wsFake.sent[0].client_id
    wsFake.emit('message.error', {
      client_id: clientId,
      error: 'Only admins can send messages in this group',
      retryable: false,
    })
    await expect(p).rejects.toThrow('Only admins')
    expect(rows()[0].status).toBe('failed')
    expect(msgApi.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60000)
    expect(wsFake.sent).toHaveLength(1)
    expect(msgApi.send).not.toHaveBeenCalled()
  })

  it('attachments and view-once stay on HTTP even when WS is connected', async () => {
    ;(msgApi.send as any).mockImplementation(async (_c: number, b: any) => ({
      success: true, data: echo(906, 'Image', b.client_id),
    }))
    await useChatStore.getState().sendMessage(CID, 'Image', undefined, [42], 'image')
    await useChatStore.getState().sendMessage(CID, 'burn', undefined, undefined, 'text', { view_once: true })
    expect(wsFake.sent).toHaveLength(0)
    expect((msgApi.send as any).mock.calls).toHaveLength(2)
  })

  it('reply_to rides the WS frame with the same fields HTTP uses', async () => {
    const p = useChatStore.getState().sendMessage(CID, 'reply', 555)
    expect(wsFake.sent[0].reply_to_id).toBe(555)
    expect(wsFake.sent[0].message_type).toBe('text')
    wsFake.emit('message.ack', {
      client_id: wsFake.sent[0].client_id,
      message: { ...echo(907, 'reply', wsFake.sent[0].client_id), reply_to_id: 555 },
    })
    await p
    expect(rows()[0].id).toBe(907)
  })
})
