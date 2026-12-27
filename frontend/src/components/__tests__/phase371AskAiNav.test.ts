import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  formatMediaSize,
  fetchMediaSize,
  conversationMediaToViewer,
} from '../../utils/mediaActions'

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')
const root = (f: string) => readFileSync(join(__dirname, '..', '..', f), 'utf8')

describe('Phase 37.1 Ask AI parity, Details, chat media navigation', () => {
  afterEach(() => vi.restoreAllMocks())

  it('formatMediaSize from real bytes only', () => {
    expect(formatMediaSize(512)).toBe('512 B')
    expect(formatMediaSize(2048)).toBe('2.0 KB')
    expect(formatMediaSize(3 * 1024 * 1024)).toBe('3.00 MB')
    expect(formatMediaSize(0)).toBeNull()
    expect(formatMediaSize(undefined)).toBeNull()
    expect(formatMediaSize(null)).toBeNull()
  })

  it('fetchMediaSize HEADs the display URL with auth same-origin', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: { get: (h: string) => (h === 'content-length' ? '4096' : null) },
    }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchMediaSize('/api/uploads/file/x.jpg', 'tok')).resolves.toBe(4096)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/uploads/file/x.jpg',
      expect.objectContaining({ method: 'HEAD' }),
    )
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('cors') }))
    await expect(fetchMediaSize('https://res.cloudinary.com/x.jpg')).resolves.toBeNull()
  })

  it('conversation media maps to viewer items with size/sender/date', () => {
    const items = conversationMediaToViewer([
      {
        attachment_id: 11, message_id: 7, conversation_id: 3,
        filename: 'stored.jpg', original_filename: 'kb.jpg',
        file_path: 'stored.jpg', file_size: 2048, mime_type: 'image/jpeg',
        cloudinary_url: 'https://res.cloudinary.com/x/kb.jpg',
        sender_id: 6, sender_name: 'Sky', is_own: false, caption: 'hi',
        created_at: '2026-12-27T11:36:00Z', reaction_summary: '❤️ 1',
        my_reactions: ['❤️'],
      },
      {
        attachment_id: 12, message_id: 8, conversation_id: 3,
        filename: 'v.mp4', original_filename: 'v.mp4', file_path: 'v.mp4',
        file_size: 4096, mime_type: 'video/mp4', cloudinary_url: null,
        sender_id: 5, sender_name: 'NOVYRA', is_own: true,
        created_at: '2026-12-27T12:00:00Z',
      },
    ])
    expect(items).toHaveLength(2)
    expect(items[0].url).toBe('https://res.cloudinary.com/x/kb.jpg')
    expect(items[0].size).toBe(2048)
    expect(items[0].sender).toBe('Sky')
    expect(items[0].dateLabel).toContain('December')
    expect(items[0].msgId).toBe(7)
    expect(items[0].attachmentId).toBe(11)
    expect(items[1].url).toBe('/api/uploads/file/v.mp4')
    expect(items[1].isOwn).toBe(true)
  })

  it('viewer widens to whole conversation, view-once never widens', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('onLoadConversationMedia')
    expect(box).toContain('start?.noDownload')
    expect(box).toContain('kz37-nav-btn left-2')
    expect(box).toContain('kz37-nav-btn right-2')
    expect(box).toContain('{idx + 1} of {items.length}')
    expect(box).toContain('Media in this chat')
    expect(box).toContain('pageSwipeDecision')
    const modals = src('ChatModals.tsx')
    expect(modals).toContain('convApi.media(conversationId, before)')
    expect(modals).toContain('conversationMediaToViewer')
  })

  it('callbacks carry displayed item; Ask/Edit send attachment_id', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('onReply(cur)')
    expect(box).toContain('onReact(cur, emoji)')
    expect(box).toContain('onAskAI(cur,')
    const page = root('pages/ChatPage.tsx')
    expect(page).toContain('aiApi.describeImage(item.msgId, question, item.attachmentId)')
    expect(page).toContain('aiApi.editImage(item.msgId, payload, item.attachmentId)')
    expect(page).toContain('handleViewerReact')
    const api = root('services/api.ts')
    expect(api).toContain('attachment_id: attachmentId')
    expect(api).toContain('/media${beforeAttachmentId')
  })

  it('Details shows real size/type/dimensions with HEAD backfill', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('formatMediaSize(cur.size)')
    expect(box).toContain('fetchMediaSize(cur.url')
    expect(box).toContain('Dimensions')
    expect(box).toContain('naturalWidth')
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('size: a.file_size')
    expect(bubble).toContain('conversationId: msg.conversation_id')
  })
})
