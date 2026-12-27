import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { attachmentUrl, downloadFilename, withRetryParam } from '../../utils/mediaActions'

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')
const page = () => readFileSync(join(__dirname, '..', '..', 'pages', 'ChatPage.tsx'), 'utf8')

describe('Phase 36 media functions', () => {
  it('attachment URL encodes filename, prefers cloudinary, never empty', () => {
    expect(attachmentUrl({ filename: 'my photo #1.jpg' })).toBe('/api/uploads/file/my%20photo%20%231.jpg')
    expect(attachmentUrl({ filename: 'a.jpg', cloudinary_url: 'https://res.cloudinary.com/x/a.jpg' }))
      .toBe('https://res.cloudinary.com/x/a.jpg')
    expect(attachmentUrl({ url: '/api/uploads/file/b.jpg' })).toBe('/api/uploads/file/b.jpg')
  })

  it('retry actually refetches with cache-bust', () => {
    expect(withRetryParam('/api/uploads/file/a.jpg', 0)).toBe('/api/uploads/file/a.jpg')
    expect(withRetryParam('/api/uploads/file/a.jpg', 123)).toBe('/api/uploads/file/a.jpg?kz_retry=123')
    expect(withRetryParam('https://x/a.jpg?y=1', 5)).toBe('https://x/a.jpg?y=1&kz_retry=5')
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('withRetryParam(url')
    expect(bubble).toContain("Image didn't load — tap to retry")
  })

  it('download filename keeps name, adds extension from mime', () => {
    expect(downloadFilename('photo', 'image/jpeg')).toBe('photo.jpg')
    expect(downloadFilename('clip.mp4', 'video/mp4')).toBe('clip.mp4')
    expect(downloadFilename(undefined, 'image/png')).toBe('kronizen-media.png')
    const box = src('Lightbox.tsx')
    expect(box).toContain('downloadAttachment(')
    expect(box).not.toContain('download={cur.name}')
  })

  it('viewer menu seated: Edit Share Star Show in chat Ask AI More', () => {
    const box = src('Lightbox.tsx')
    for (const label of ['Edit', 'Share', 'Star', 'Unstar', 'Show in chat', 'Ask Kronizen AI', 'More', 'Details', 'Copy link', 'Forward', 'Delete']) {
      expect(box).toContain(label)
    }
    expect(box).toContain('kz36-star-on')
    expect(box).toContain('aria-pressed={!!isSaved?.(msgId)}')
    expect(box).toContain('Delete this message?')
    expect(box).toContain('autoFocus')
  })

  it('editor: rotate crop filter draw text, save + send edited', () => {
    const ed = src('MediaEditor.tsx')
    for (const label of ['Rotate 90 degrees', 'Square', '4:5', '16:9', 'Vivid', 'Mono', 'Draw', 'Text on photo', 'Save edited', 'Send edited']) {
      expect(ed).toContain(label)
    }
    expect(ed).toContain("canvas.toBlob")
    expect(page()).toContain('handleViewerSendEdited')
    expect(page()).toContain('uploadApi.upload(file)')
  })

  it('ask AI + show in chat + delete wired to real handlers', () => {
    const pg = page()
    expect(pg).toContain('aiApi.describeImage')
    expect(pg).toContain('jumpToMessageId(currentConversationId, id)')
    expect(pg).toContain('m.sender_id === user.id')
  })

  it('view-once restrictions preserved in menu', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('!restricted && !isVideo && !isPdf')
    expect(box).toContain('restricted = !!cur?.noDownload')
  })
})
