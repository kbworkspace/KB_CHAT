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

export async function downloadMedia(
  url: string,
  name: string | undefined,
  mime?: string,
  token?: string | null,
): Promise<'saved' | 'opened'> {
  const filename = downloadFilename(name, mime)
  try {
    const sameOrigin = url.startsWith('/') || url.startsWith(window.location.origin)
    const res = await fetch(url, {
      credentials: sameOrigin ? 'include' : 'omit',
      headers: sameOrigin && token ? { Authorization: `Bearer ${token}` } : undefined,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    const type = blob.type || mime || 'application/octet-stream'
    const objectUrl = URL.createObjectURL(new Blob([blob], { type }))
    const a = document.createElement('a')
    a.href = objectUrl
    a.download = downloadFilename(filename, type)
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000)
    return 'saved'
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer')
    return 'opened'
  }
}

/**
 * Phase 37 — download through the same-origin gated endpoint
 * (GET /api/uploads/download/{attachmentId}, Content-Disposition:
 * attachment). Blob-save first; Web Share with the file as fallback
 * (some Android browsers silently drop blob downloads); honest result.
 */
export type DownloadResult = 'saved' | 'shared' | 'opened' | 'failed'

export async function downloadAttachment(
  attachmentId: number | undefined,
  fallbackUrl: string,
  name: string | undefined,
  mime?: string,
  token?: string | null,
): Promise<DownloadResult> {
  const filename = downloadFilename(name, mime)
  try {
    const url = attachmentId != null ? `/api/uploads/download/${attachmentId}` : fallbackUrl
    const sameOrigin = url.startsWith('/') || url.startsWith(window.location.origin)
    const res = await fetch(url, {
      credentials: sameOrigin ? 'include' : 'omit',
      headers: sameOrigin && token ? { Authorization: `Bearer ${token}` } : undefined,
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    const type = blob.type || mime || 'application/octet-stream'
    const file = new File([blob], downloadFilename(filename, type), { type })
    try {
      const objectUrl = URL.createObjectURL(file)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = file.name
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000)
      return 'saved'
    } catch {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: file.name })
        return 'shared'
      }
      throw new Error('save failed')
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') return 'failed' // user dismissed share
    try {
      window.open(fallbackUrl, '_blank', 'noopener,noreferrer')
      return 'opened'
    } catch {
      return 'failed'
    }
  }
}
