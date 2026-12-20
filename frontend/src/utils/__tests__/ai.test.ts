import { describe, expect, it } from 'vitest'
import {
  AI_LIMITS, agentConvKey, readAgentConvId, normalizeAiMessages,
  normalizeAiConversations, groupAiConversations, validateAiAttachment,
  isAudioFile, aiStatusLabel, aiErrorMessage,
} from '../ai'

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  }
}

describe('Phase 11 AI conversation storage', () => {
  it('keys the shared thread per user', () => {
    expect(agentConvKey(42)).toBe('kb_agent_conv_id_42')
    expect(agentConvKey(null)).toBeNull()
    expect(agentConvKey('')).toBeNull()
  })

  it('migrates the legacy global key once, then removes it', () => {
    const storage = fakeStorage({ kb_agent_conv_id: '11' })
    expect(readAgentConvId(storage, 42)).toBe(11)
    expect(storage.map.get('kb_agent_conv_id_42')).toBe('11')
    expect(storage.map.has('kb_agent_conv_id')).toBe(false)
    // A different account on the same device does not inherit the thread.
    expect(readAgentConvId(storage, 7)).toBeNull()
  })

  it('prefers the per-user key and ignores malformed values', () => {
    const storage = fakeStorage({ kb_agent_conv_id_42: '5', kb_agent_conv_id: '9' })
    expect(readAgentConvId(storage, 42)).toBe(5)
    expect(readAgentConvId(fakeStorage({ kb_agent_conv_id_42: 'nope' }), 42)).toBeNull()
    expect(readAgentConvId(fakeStorage(), null)).toBeNull()
  })
})

describe('Phase 11 AI history normalization', () => {
  it('drops malformed rows and keeps user/assistant turns', () => {
    const rows = normalizeAiMessages([
      { role: 'user', content: 'hi', created_at: '2026-12-19T10:00:00Z' },
      { role: 'system', content: 'secret prompt' },
      { role: 'assistant', content: 42 },
      null,
      { role: 'assistant', content: 'hello', created_at: 'not-a-date' },
    ])
    expect(rows.map(r => r.content)).toEqual(['hi', 'hello'])
    expect(rows[1].timestamp).toBeInstanceOf(Date)
    expect(normalizeAiMessages('nope')).toEqual([])
  })

  it('dedupes conversations, sorts newest first, groups by day', () => {
    const now = new Date('2026-12-20T12:00:00')
    const list = normalizeAiConversations([
      { id: 1, title: 'Old', message_count: 2, updated_at: '2026-12-10T12:00:00' },
      { id: 2, title: '', message_count: 4, updated_at: '2026-12-20T09:00:00' },
      { id: 2, title: 'Dupe', message_count: 9, updated_at: '2026-12-20T10:00:00' },
      { id: 3, title: 'Yesterday chat', updated_at: '2026-12-19T23:00:00' },
      { id: 'x', title: 'Bad' },
    ])
    expect(list.map(c => c.id)).toEqual([2, 3, 1])
    expect(list[0].title).toBe('Untitled chat')
    const groups = groupAiConversations(list, now)
    expect(groups.map(g => [g.label, g.items.map(c => c.id)])).toEqual([
      ['Today', [2]],
      ['Yesterday', [3]],
      ['Earlier', [1]],
    ])
  })
})

describe('Phase 11 AI attachment safety', () => {
  it('rejects oversize and secret-looking files', () => {
    expect(validateAiAttachment({ name: 'notes.txt', size: 100 })).toEqual({ ok: true })
    expect(validateAiAttachment({ name: 'big.pdf', size: 6 * 1024 * 1024 }).ok).toBe(false)
    for (const name of ['.env', '.env.local', 'prod.env', 'api-key.txt', 'my_secret.json', 'id_rsa.pem', 'cert.key']) {
      const check = validateAiAttachment({ name, size: 10 })
      expect(check.ok, name).toBe(false)
    }
  })

  it('detects audio by type or extension', () => {
    expect(isAudioFile({ name: 'a.bin', type: 'audio/mpeg' })).toBe(true)
    expect(isAudioFile({ name: 'voice.M4A' })).toBe(true)
    expect(isAudioFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
  })
})

describe('Phase 11 AI honest status and errors', () => {
  it('never invents a model name', () => {
    expect(aiStatusLabel(null).pill).toBe('Checking…')
    expect(aiStatusLabel({ live: false }).pill).toBe('Help-guide mode')
    expect(aiStatusLabel({ live: true }).detail).not.toMatch(/gpt|llama|gemini/i)
    expect(aiStatusLabel({ live: true, model: 'some-model' }).detail).toContain('some-model')
  })

  it('maps errors to plain words', () => {
    expect(aiErrorMessage({ response: { status: 429 } })).toMatch(/Too many requests/)
    expect(aiErrorMessage({ code: 'ERR_NETWORK' })).toMatch(/offline/)
    expect(aiErrorMessage({ response: { status: 422, data: { detail: 'Message must not be empty' } } }))
      .toBe('Message must not be empty')
    expect(aiErrorMessage(new Error('boom'))).toMatch(/Something went wrong/)
  })

  it('image limit matches the backend prompt cap', () => {
    expect(AI_LIMITS.image).toBe(2000)
    expect(AI_LIMITS.chat).toBeGreaterThan(AI_LIMITS.image)
  })
})
