/**
 * Phase 26.1 — media upload quality.
 *
 * "standard" (default) downscales photos on the device before upload:
 * longest side capped at 1600px, re-encoded as JPEG quality 0.82, and
 * the result is used only when it is actually smaller. "original"
 * sends the file untouched. GIFs (animation), videos, documents and
 * avatars are never touched — avatar upload uses its own endpoint and
 * does not come through here. Any failure falls back to the original
 * file, so an upload can never break because of compression.
 *
 * The quality value is a server setting; the settings store mirrors
 * every server key into localStorage (`kb_setting_media_upload_quality`)
 * on init and on update, so reading it here needs no store import
 * (services/api.ts importing the store would be circular).
 */

export type MediaUploadQuality = 'standard' | 'original'

export const MEDIA_QUALITY_MAX_SIDE = 1600
export const MEDIA_QUALITY_JPEG_QUALITY = 0.82
export const MEDIA_QUALITY_STORAGE_KEY = 'kb_setting_media_upload_quality'

const COMPRESSIBLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

export function readMediaUploadQuality(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): MediaUploadQuality {
  try {
    const raw = storage?.getItem(MEDIA_QUALITY_STORAGE_KEY)
    if (raw != null) {
      const parsed = JSON.parse(raw)
      if (parsed === 'original' || parsed === 'standard') return parsed
    }
  } catch {}
  return 'standard'
}

/** Pure decision: should this file be downscaled at this quality? */
export function shouldCompress(
  file: { type: string },
  quality: MediaUploadQuality,
): boolean {
  return quality === 'standard' && COMPRESSIBLE_TYPES.has((file.type || '').toLowerCase())
}

/** Pure target size: cap the longest side, never upscale, keep aspect. */
export function targetDimensions(
  width: number,
  height: number,
  maxSide: number = MEDIA_QUALITY_MAX_SIDE,
): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (!longest || longest <= maxSide) return { width, height }
  const scale = maxSide / longest
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

/** photo.png -> photo.jpg (the re-encode is always JPEG). */
export function compressedFilename(name: string): string {
  const base = (name || 'photo').replace(/\.[^.]+$/, '')
  return `${base || 'photo'}.jpg`
}

/** Use the compressed file only when it is genuinely smaller. */
export function pickSmaller<T extends { size: number }>(original: T, compressed: T): T {
  return compressed.size < original.size ? compressed : original
}

/**
 * Downscale a photo for upload when quality=standard. Returns the
 * original file untouched for original quality, non-photo files, or
 * any failure along the way.
 */
export async function maybeCompressForUpload(
  file: File,
  quality: MediaUploadQuality = readMediaUploadQuality(),
): Promise<File> {
  if (!shouldCompress(file, quality)) return file
  try {
    const bitmap = await createImageBitmap(file)
    try {
      const { width, height } = targetDimensions(bitmap.width, bitmap.height)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) return file
      // JPEG has no alpha: paint white first so transparent PNG/WebP
      // areas do not turn black.
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, width, height)
      ctx.drawImage(bitmap, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', MEDIA_QUALITY_JPEG_QUALITY),
      )
      if (!blob) return file
      const compressed = new File([blob], compressedFilename(file.name), {
        type: 'image/jpeg',
        lastModified: file.lastModified,
      })
      return pickSmaller(file, compressed)
    } finally {
      bitmap.close?.()
    }
  } catch {
    return file
  }
}
