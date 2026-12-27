/**
 * Phase 36 — media viewer actions that actually seat properly.
 *
 * Download: a plain `<a download>` is ignored cross-origin (Cloudinary),
 * so the browser just navigated to the file. Fetch the bytes (with the
 * auth header for same-origin /api files) and save via object URL with
 * the correct filename/type; fall back to opening the URL honestly.
 *
 * Retry: remounting an <img> with the same src replays the cached
 * failure. A cache-busting retry parameter forces a real refetch.
 */

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'application/pdf': 'pdf',
}

export function downloadFilename(name: string | undefined, mime?: string): string {
  const clean = (name || 'kronizen-media').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'kronizen-media'
  if (/\.[a-z0-9]{2,5}$/i.test(clean)) return clean
  const ext = mime ? EXT_BY_MIME[mime.toLowerCase()] : undefined
  return ext ? `${clean}.${ext}` : clean
}

export function withRetryParam(url: string, nonce: number): string {
  if (!nonce) return url
  const sep = url.includes('?') ? '&' : '?'
  return `${url}${sep}kz_retry=${nonce}`
}

/** Resolve an attachment to a loadable URL (filename always encoded). */
export function attachmentUrl(a: {
  filename?: string | null
  file_path?: string | null
  cloudinary_url?: string | null
  url?: string | null
}): string {
  if (a?.cloudinary_url) return a.cloudinary_url
  if (a?.url) return a.url
  if (typeof a?.file_path === 'string' && a.file_path.startsWith('/api')) return a.file_path
  return `/api/uploads/file/${encodeURIComponent(a?.filename || '')}`
}

/**
 * Phase 37.2 — save image/video into the phone Gallery.
 *
 * Native Android (Capacitor): the in-repo KronizenGallery plugin streams
 * the file straight into MediaStore (Pictures/Kronizen or
 * Movies/Kronizen) — no blob in memory, visible in Gallery/Photos
 * immediately, no storage permission needed on Android 10+. Needs an
 * APK rebuild to land; older APKs fall through to the web path.
 *
 * Web/PWA: Web Share with the File first on touch devices (the sheet's
 * "Save to gallery/Photos"), anchor download otherwise/fallback.
 * Never opens a new tab. "Saved to gallery" is only claimed when the
 * native save actually completed.
 */
export type DownloadResult = 'gallery' | 'shared' | 'saved' | 'cancelled' | 'failed'
export interface DownloadOptions {
  onProgress?: (percent: number | null) => void
}

interface GalleryPlugin {
  save(opts: {
    url: string
    filename: string
    mime: string
    headers?: Record<string, string>
  }): Promise<{ uri?: string; path?: string }>
  addListener?: (
    event: 'progress',
    cb: (data: { percent?: number }) => void,
  ) => Promise<{ remove: () => void }>
}

function nativeGalleryPlugin(): GalleryPlugin | null {
  try {
    const cap = (window as any)?.Capacitor
    if (!cap?.isNativePlatform?.()) return null
    const plugin = cap?.Plugins?.KronizenGallery
    return plugin?.save ? (plugin as GalleryPlugin) : null
  } catch {
    return null
  }
}

// Native shell serves the SPA from a device-local origin, so relative
// /api URLs must go to production (mirrors PROD_ORIGIN in services/api).
const PROD_ORIGIN = 'https://kb-chat-1.onrender.com'

function absoluteUrl(url: string): string {
  if (url.startsWith('/')) return `${PROD_ORIGIN}${url}`
  try {
    return new URL(url, window.location.href).toString()
  } catch {
    return url
  }
}

function isTouchDevice(): boolean {
  try {
    return (
      window.matchMedia?.('(pointer: coarse)')?.matches ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '')
    )
  } catch {
    return false
  }
}

async function fetchBlobWithProgress(
  url: string,
  token?: string | null,
  onProgress?: DownloadOptions['onProgress'],
): Promise<Blob> {
  const sameOrigin = url.startsWith('/') || url.startsWith(window.location.origin)
  const res = await fetch(url, {
    credentials: sameOrigin ? 'include' : 'omit',
    headers: sameOrigin && token ? { Authorization: `Bearer ${token}` } : undefined,
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 0
  if (!res.body?.getReader || !total) {
    onProgress?.(null)
    return res.blob()
  }
  const reader = res.body.getReader()
  const chunks: BlobPart[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value as BlobPart)
      received += value.byteLength
      onProgress?.(Math.min(100, Math.round((received / total) * 100)))
    }
  }
  return new Blob(chunks, { type: res.headers.get('content-type') || '' })
}

function anchorSave(file: File): void {
  const objectUrl = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000)
}

export async function saveMediaToGallery(
  url: string,
  name: string | undefined,
  mime?: string,
  token?: string | null,
  opts?: DownloadOptions,
): Promise<DownloadResult> {
  const filename = downloadFilename(name, mime)
  const type = mime || 'application/octet-stream'
  // 1) Native Android: stream into MediaStore gallery collections.
  const plugin = nativeGalleryPlugin()
  if (plugin && (type.startsWith('image/') || type.startsWith('video/'))) {
    let sub: { remove: () => void } | undefined
    try {
      sub = await plugin.addListener?.('progress', (d) => {
        if (typeof d?.percent === 'number') opts?.onProgress?.(d.percent)
      })
      const sameOrigin = url.startsWith('/') || url.startsWith(window.location.origin)
      await plugin.save({
        url: absoluteUrl(url),
        filename,
        mime: type,
        headers: sameOrigin && token ? { Authorization: `Bearer ${token}` } : undefined,
      })
      opts?.onProgress?.(100)
      return 'gallery'
    } catch {
      // Plugin missing/failed (old APK, permission denied): fall through
      // to the web path rather than claiming a gallery save.
    } finally {
      sub?.remove?.()
    }
  }
  // 2) Web/PWA: fetch bytes (progress), share-sheet on touch, else anchor.
  try {
    const blob = await fetchBlobWithProgress(url, token, opts?.onProgress)
    const fileType = blob.type || type
    const file = new File([blob], downloadFilename(filename, fileType), { type: fileType })
    if (isTouchDevice() && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: file.name })
        return 'shared'
      } catch (e: any) {
        if (e?.name === 'AbortError') return 'cancelled'
        // Gesture expired / share refused: anchor fallback below.
      }
    }
    anchorSave(file)
    return 'saved'
  } catch {
    return 'failed'
  }
}

export async function downloadMedia(
  url: string,
  name: string | undefined,
  mime?: string,
  token?: string | null,
  opts?: DownloadOptions,
): Promise<DownloadResult> {
  return saveMediaToGallery(url, name, mime, token, opts)
}

export async function downloadAttachment(
  attachmentId: number | undefined,
  fallbackUrl: string,
  name: string | undefined,
  mime?: string,
  token?: string | null,
  opts?: DownloadOptions,
): Promise<DownloadResult> {
  const url = attachmentId != null ? `/api/uploads/download/${attachmentId}` : fallbackUrl
  return saveMediaToGallery(url, name, mime, token, opts)
}

/** Phase 37.1 — Details size label from real byte counts. */
export function formatMediaSize(bytes?: number | null): string | null {
  if (bytes == null || !Number.isFinite(bytes) || bytes <= 0) return null
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/**
 * Phase 37.1 — backfill a missing size from the same URL that displays
 * the media (HEAD, content-length). Same-origin requests carry auth;
 * cross-origin (Cloudinary) HEAD may be CORS-blocked, then we honestly
 * keep "Unknown" rather than inventing a number.
 */
export async function fetchMediaSize(
  url: string,
  token?: string | null,
): Promise<number | null> {
  try {
    const sameOrigin = url.startsWith('/') || url.startsWith(window.location.origin)
    const res = await fetch(url, {
      method: 'HEAD',
      credentials: sameOrigin ? 'include' : 'omit',
      headers: sameOrigin && token ? { Authorization: `Bearer ${token}` } : undefined,
    })
    if (!res.ok) return null
    const len = Number(res.headers.get('content-length'))
    return Number.isFinite(len) && len > 0 ? len : null
  } catch {
    return null
  }
}

export interface ConversationMediaItem {
  attachment_id: number
  message_id: number
  conversation_id: number
  filename?: string | null
  original_filename?: string | null
  file_path?: string | null
  file_size?: number | null
  mime_type?: string | null
  cloudinary_url?: string | null
  sender_id?: number | null
  sender_name?: string | null
  is_own?: boolean
  caption?: string | null
  created_at?: string | null
  reaction_summary?: string | null
  my_reactions?: string[]
}

/** Map the conversation media endpoint into viewer items (37.1 nav). */
export function conversationMediaToViewer(items: ConversationMediaItem[]) {
  return (items || []).map((m) => {
    const when = m.created_at ? new Date(m.created_at) : null
    const valid = when && !Number.isNaN(when.getTime()) ? when : null
    return {
      url: attachmentUrl(m),
      name: m.original_filename || m.filename || 'media',
      type: m.mime_type || undefined,
      caption: m.caption || undefined,
      sender: m.sender_name || (m.is_own ? 'You' : undefined),
      senderId: m.sender_id ?? undefined,
      time: valid
        ? valid.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })
        : undefined,
      dateLabel: valid
        ? valid.toLocaleString('en-IN', {
            day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit',
          })
        : undefined,
      msgId: m.message_id,
      attachmentId: m.attachment_id,
      conversationId: m.conversation_id,
      size: m.file_size ?? undefined,
      isOwn: !!m.is_own,
      reactionSummary: m.reaction_summary || undefined,
      myReactions: m.my_reactions || [],
    }
  })
}
