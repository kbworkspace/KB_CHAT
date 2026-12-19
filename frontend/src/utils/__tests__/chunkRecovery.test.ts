import { describe, expect, it, vi } from 'vitest'
import {
  CHUNK_RECOVERY_KEY,
  chunkRecoveryUrl,
  isStaleChunkError,
  recoverFromStaleChunk,
  shouldRecoverFromStaleChunk,
} from '../chunkRecovery'

describe('stale chunk recovery', () => {
  it('recognizes module/MIME/dynamic-import failures only', () => {
    expect(isStaleChunkError(new Error('Failed to load module script: MIME type text/html'))).toBe(true)
    expect(isStaleChunkError('Failed to fetch dynamically imported module')).toBe(true)
    expect(isStaleChunkError(new Error('Network request failed'))).toBe(false)
  })

  it('reloads once with a cache-bust and then refuses to loop', () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) },
    }
    const navigate = vi.fn()
    const error = new Error('Failed to load module script')
    expect(recoverFromStaleChunk(error, {
      storage,
      href: 'https://example.test/chat?conv=4#latest',
      now: 100_000,
      navigate,
    })).toBe(true)
    expect(values.get(CHUNK_RECOVERY_KEY)).toBe('100000')
    expect(navigate).toHaveBeenCalledWith(
      'https://example.test/chat?conv=4&__kryzen_refresh=100000#latest',
    )
    expect(recoverFromStaleChunk(error, {
      storage,
      href: 'https://example.test/chat',
      now: 120_000,
      navigate,
    })).toBe(false)
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(shouldRecoverFromStaleChunk('100000', 160_000)).toBe(true)
  })

  it('builds a recovery URL without dropping route state', () => {
    expect(chunkRecoveryUrl('https://example.test/chat?conv=9', 42)).toBe(
      'https://example.test/chat?conv=9&__kryzen_refresh=42',
    )
  })
})
