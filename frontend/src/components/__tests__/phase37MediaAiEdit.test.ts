import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { downloadAttachment } from '../../utils/mediaActions'

const src = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8')
const css = () => src('phase35-media-viewer.css')

describe('Phase 37 media AI edit', () => {
  afterEach(() => vi.restoreAllMocks())

  it('Ask AI + Details sheets seated: flex wrap, min(92vw,480px), safe-area', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('kz37-sheet-wrap')
    expect(box).not.toContain('kz36-sheet')
    expect(box).not.toContain('-translate-x-1/2 -translate-y-1/2')
    const c = css()
    expect(c).toContain('width: min(92vw, 480px)')
    expect(c).toContain('env(safe-area-inset-bottom)')
    expect(c).toContain('justify-content: center')
  })

  it('zoom menu items removed; pinch + double-tap + nav remain', () => {
    const box = src('Lightbox.tsx')
    expect(box).not.toContain('Zoom in')
    expect(box).not.toContain('Zoom out')
    expect(box).not.toContain('ZoomIn')
    expect(box).toContain('Two-finger pan')
    expect(box).toContain('Double-tap focal zoom')
    expect(box).toContain('kz37-nav-btn left-2')
    expect(box).toContain('kz37-nav-btn right-2')
    expect(box).toContain('kz37-thumbs')
    expect(box).toContain('of {items.length}')
    expect(box).toContain('pageSwipeDecision')
  })

  it('download uses same-origin endpoint with honest toast', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('downloadAttachment(')
    expect(box).toContain('Could not save — tap Retry')
    const actions = readFileSync(join(__dirname, '..', '..', 'utils', 'mediaActions.ts'), 'utf8')
    expect(actions).toContain('/api/uploads/download/${attachmentId}')
    expect(actions).toContain('navigator.canShare')
    const bubble = src('MessageBubble.tsx')
    expect(bubble).toContain('attachmentId: a.id')
  })

  it('downloadAttachment fetches endpoint with auth and saves blob', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      headers: { get: (h: string) => (h === 'content-type' ? 'image/jpeg' : null) },
      blob: async () => new Blob(['x'], { type: 'image/jpeg' }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
    const click = vi.fn()
    const origCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag) as HTMLAnchorElement
      if (tag === 'a') el.click = click
      return el
    })
    const result = await downloadAttachment(11, 'https://cdn/x.jpg', 'photo.jpg', 'image/jpeg', 'tok')
    expect(result).toBe('saved')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/uploads/download/11',
      expect.objectContaining({ headers: { Authorization: 'Bearer tok' } }),
    )
    expect(click).toHaveBeenCalled()
  })

  it('editor: undo/redo, brush, text, sticker, sliders, flip', () => {
    const ed = src('MediaEditor.tsx')
    for (const label of [
      'Undo', 'Redo', 'Flip horizontal', 'Brush colour', 'Brush size',
      'Text colour', 'Text size', 'Add sticker', 'Brightness', 'Contrast',
      'Saturation', 'Save edited', 'Send edited',
    ]) {
      expect(ed).toContain(label)
    }
    expect(ed).toContain('setPast')
    expect(ed).toContain('setFuture')
  })

  it('Edit with AI: modes, presets, compare, honest label, send/save/retry', () => {
    const panel = src('AiEditPanel.tsx')
    for (const label of [
      'Edit with AI', 'Describe', 'Restyle', 'Ideas', 'Background',
      'Cool', 'Cartoon', 'Dreamy', 'Compare before and after',
      'Send edited', 'Save', 'Retry', 'AI recreation',
    ]) {
      expect(panel).toContain(label)
    }
    const box = src('Lightbox.tsx')
    expect(box).toContain('Edit with AI')
    expect(box).toContain('<AiEditPanel')
    // View-once stays restricted from AI edit too.
    expect(box).toContain('aiEditOpen && !restricted')
  })

  it('ask AI error is plain language, never raw status', () => {
    const box = src('Lightbox.tsx')
    expect(box).toContain('could not view this image right now. Please try again.')
    expect(box).not.toContain('e?.message ||')
  })
})
