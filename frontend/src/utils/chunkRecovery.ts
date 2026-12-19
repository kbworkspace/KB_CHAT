export const CHUNK_RECOVERY_KEY = 'kryzen:chunk-recovery-at'
export const CHUNK_RECOVERY_PARAM = '__kryzen_refresh'
export const CHUNK_RECOVERY_WINDOW_MS = 60_000

const STALE_CHUNK_PATTERNS = [
  /failed to load module script/i,
  /expected a javascript(?:-or-wasm)? module script/i,
  /mime type.*text\/html/i,
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /chunkloaderror/i,
  /loading chunk [\w-]+ failed/i,
]

export function isStaleChunkError(error: unknown): boolean {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? `${error.name}: ${error.message}`
        : typeof (error as any)?.message === 'string'
          ? (error as any).message
          : ''
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(message))
}

export function shouldRecoverFromStaleChunk(
  lastRecoveryAt: string | number | null | undefined,
  now = Date.now(),
): boolean {
  const last = Number(lastRecoveryAt)
  return !Number.isFinite(last) || last <= 0 || now - last >= CHUNK_RECOVERY_WINDOW_MS
}

export function chunkRecoveryUrl(href: string, now = Date.now()): string {
  const url = new URL(href)
  url.searchParams.set(CHUNK_RECOVERY_PARAM, String(now))
  return url.toString()
}

type RecoveryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * Reload exactly once for a stale deploy. Returns false when a recovery was
 * already attempted inside the bounded window, so callers can show a friendly
 * manual-reload UI instead of looping.
 */
export function recoverFromStaleChunk(
  error: unknown,
  options: {
    storage?: RecoveryStorage | null
    href?: string
    now?: number
    navigate?: (url: string) => void
  } = {},
): boolean {
  if (!isStaleChunkError(error)) return false
  const now = options.now ?? Date.now()
  let storage = options.storage
  if (storage === undefined) {
    try { storage = window.sessionStorage } catch { storage = null }
  }
  let last: string | null = null
  try { last = storage?.getItem(CHUNK_RECOVERY_KEY) ?? null } catch {}
  if (!shouldRecoverFromStaleChunk(last, now)) return false
  try { storage?.setItem(CHUNK_RECOVERY_KEY, String(now)) } catch {}
  const href = options.href ?? window.location.href
  const navigate = options.navigate ?? ((url: string) => window.location.replace(url))
  navigate(chunkRecoveryUrl(href, now))
  return true
}

/** Remove the one-time cache-bust marker after a successful boot. */
export function clearChunkRecoveryMarker(): void {
  try {
    const url = new URL(window.location.href)
    if (!url.searchParams.has(CHUNK_RECOVERY_PARAM)) return
    url.searchParams.delete(CHUNK_RECOVERY_PARAM)
    window.history.replaceState(window.history.state, '', url.toString())
  } catch {}
}

export function installChunkRecoveryHandlers(): void {
  if (typeof window === 'undefined') return
  window.addEventListener('vite:preloadError', (event) => {
    const payload = (event as any).payload
    if (recoverFromStaleChunk(payload ?? 'Failed to fetch dynamically imported module')) {
      event.preventDefault()
    }
  })
  window.addEventListener('unhandledrejection', (event) => {
    if (recoverFromStaleChunk(event.reason)) event.preventDefault()
  })
}
