import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { downloadAttachment, saveMediaToGallery } from '../../utils/mediaActions'

const read = (...p: string[]) => readFileSync(join(__dirname, '..', '..', '..', ...p), 'utf8')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (window as any).Capacitor
})

function stubFetchOk(type = 'image/jpeg') {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    headers: { get: (h: string) => (h === 'content-type' ? type : null) },
    blob: async () => new Blob(['x'], { type }),
  }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function stubAnchor() {
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
  const click = vi.fn()
  const origCreate = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
    const el = origCreate(tag) as HTMLAnchorElement
    if (tag === 'a') el.click = click
    return el
  })
  return click
}

describe('phase 37.2 gallery download', () => {
  it('native Android saves via KronizenGallery plugin with absolute URL + auth', async () => {
    const save = vi.fn(async () => ({ uri: 'content://media/1', path: 'Pictures/Kronizen/kb.jpg' }))
    ;(window as any).Capacitor = {
      isNativePlatform: () => true,
      Plugins: { KronizenGallery: { save } },
    }
    const progress: (number | null)[] = []
    const result = await downloadAttachment(7, 'https://cdn/kb.jpg', 'kb.jpg', 'image/jpeg', 'tok', {
      onProgress: (p) => progress.push(p),
    })
    expect(result).toBe('gallery')
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://kb-chat-1.onrender.com/api/uploads/download/7',
      filename: 'kb.jpg',
      mime: 'image/jpeg',
      headers: { Authorization: 'Bearer tok' },
    }))
    expect(progress).toContain(100)
  })

  it('native plugin failure falls back to web, never claims gallery', async () => {
    ;(window as any).Capacitor = {
      isNativePlatform: () => true,
      Plugins: { KronizenGallery: { save: vi.fn(async () => { throw new Error('denied') }) } },
    }
    stubFetchOk('video/mp4')
    const click = stubAnchor()
    const result = await saveMediaToGallery('/api/uploads/download/9', 'clip.mp4', 'video/mp4', 'tok')
    expect(result).toBe('saved')
    expect(click).toHaveBeenCalled()
  })

  it('touch web uses Web Share with the File (Save to gallery sheet)', async () => {
    stubFetchOk()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const share = vi.fn(async (_data: any) => {})
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true })
    Object.defineProperty(navigator, 'share', { value: share, configurable: true })
    const result = await saveMediaToGallery('https://cdn/kb.jpg', 'kb.jpg', 'image/jpeg')
    expect(result).toBe('shared')
    expect(share.mock.calls[0][0].files[0].name).toBe('kb.jpg')
  })

  it('share dismissed is cancelled, fetch failure is failed, never opens a tab', async () => {
    stubFetchOk()
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    Object.defineProperty(navigator, 'canShare', { value: () => true, configurable: true })
    Object.defineProperty(navigator, 'share', {
      value: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }) }),
      configurable: true,
    })
    expect(await saveMediaToGallery('https://cdn/kb.jpg', 'kb.jpg', 'image/jpeg')).toBe('cancelled')

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    const open = vi.fn()
    vi.stubGlobal('open', open)
    expect(await saveMediaToGallery('https://cdn/kb.jpg', 'kb.jpg', 'image/jpeg')).toBe('failed')
    expect(open).not.toHaveBeenCalled()
    const actions = read('src', 'utils', 'mediaActions.ts')
    expect(actions).not.toContain("window.open")
  })

  it('progress streams from content-length', async () => {
    const chunks = [new Uint8Array(50), new Uint8Array(50)]
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      headers: { get: (h: string) => (h === 'content-length' ? '100' : 'video/mp4') },
      body: {
        getReader: () => ({
          read: async () => chunks.length
            ? { done: false, value: chunks.shift() }
            : { done: true, value: undefined },
        }),
      },
    })))
    stubAnchor()
    const progress: (number | null)[] = []
    const result = await saveMediaToGallery('https://cdn/clip.mp4', 'clip.mp4', 'video/mp4', null, {
      onProgress: (p) => progress.push(p),
    })
    expect(result).toBe('saved')
    expect(progress).toEqual([50, 100])
  })

  it('native plugin: MediaStore Pictures/Movies Kronizen, pending, scan, permission', () => {
    const java = read('android', 'app', 'src', 'main', 'java', 'com', 'kryzen', 'chat', 'KronizenGalleryPlugin.java')
    expect(java).toContain('MediaStore.Images.Media')
    expect(java).toContain('MediaStore.Video.Media')
    expect(java).toContain('DIRECTORY_PICTURES')
    expect(java).toContain('DIRECTORY_MOVIES')
    expect(java).toContain('"/Kronizen"')
    expect(java).toContain('IS_PENDING')
    expect(java).toContain('MediaScannerConnection.scanFile')
    expect(java).toContain('WRITE_EXTERNAL_STORAGE')
    expect(java).toContain('notifyListeners("progress"')
    const main = read('android', 'app', 'src', 'main', 'java', 'com', 'kryzen', 'chat', 'MainActivity.java')
    expect(main).toContain('registerPlugin(KronizenGalleryPlugin.class)')
    const manifest = read('android', 'app', 'src', 'main', 'AndroidManifest.xml')
    expect(manifest).toContain('WRITE_EXTERNAL_STORAGE')
    expect(manifest).toContain('maxSdkVersion="28"')
  })

  it('viewer toast claims gallery only on gallery result, with Retry on failure', () => {
    const box = read('src', 'components', 'Lightbox.tsx')
    expect(box).toContain("result === 'gallery' ? 'Saved to gallery'")
    expect(box).toContain('Saving… ${pct}%')
    expect(box).toContain('Could not save — tap Retry')
    expect(box).not.toContain('new tab')
  })
})
