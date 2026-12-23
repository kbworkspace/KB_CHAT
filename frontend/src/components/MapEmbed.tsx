import { useEffect, useRef, useState } from 'react'
import { MapPin } from 'lucide-react'
import { osmEmbedUrl } from '../utils/liveLocation'

/** OpenStreetMap embed with a graceful fallback.
 *
 * The iframe origin (https://www.openstreetmap.org) is allowlisted in the
 * backend CSP frame-src — without that the browser replaces the map with
 * a "This content is blocked" frame. If the embed still cannot load
 * (offline, OSM down, blocked), show coordinates + a prominent Open map
 * button instead of the browser's blocked frame.
 *
 * Failure detection: iframe onError, or no onLoad within 10s of the card
 * becoming visible (IntersectionObserver, so lazy off-screen cards do not
 * false-trigger). Live coordinate updates change src without resetting
 * the loaded state, so the map does not flicker back to the placeholder. */
export function MapEmbed({
  lat,
  lon,
  url,
  title,
  grayscale = false,
}: {
  lat: number
  lon: number
  url: string
  title: string
  grayscale?: boolean
}) {
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const loadedRef = useRef(false)

  useEffect(() => {
    if (failed || loadedRef.current) return
    let timer: ReturnType<typeof setTimeout> | null = null
    const startTimer = () => {
      if (timer || loadedRef.current) return
      timer = setTimeout(() => {
        if (!loadedRef.current) setFailed(true)
      }, 10000)
    }
    const el = wrapRef.current
    let observer: IntersectionObserver | null = null
    if (el && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            startTimer()
            observer?.disconnect()
          }
        },
        { rootMargin: '200px' },
      )
      observer.observe(el)
    } else {
      startTimer()
    }
    return () => {
      if (timer) clearTimeout(timer)
      observer?.disconnect()
    }
  }, [failed, attempt])

  const coords = `${lat.toFixed(5)}, ${lon.toFixed(5)}`

  if (failed) {
    return (
      <div
        ref={wrapRef}
        className="h-36 flex flex-col items-center justify-center gap-1.5 bg-muted/60 px-3 text-center"
        role="img"
        aria-label={`Map preview unavailable for ${coords}`}
      >
        <MapPin className="w-6 h-6 text-primary" aria-hidden="true" />
        <p className="text-xs font-medium tabular-nums">{coords}</p>
        <p className="text-[11px] opacity-70">Map preview unavailable</p>
        <div className="flex gap-1.5 mt-0.5">
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="min-h-[44px] inline-flex items-center px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:opacity-90 transition-opacity"
          >
            Open map
          </a>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              loadedRef.current = false
              setLoaded(false)
              setFailed(false)
              setAttempt((a) => a + 1)
            }}
            className="min-h-[44px] inline-flex items-center px-3 rounded-lg bg-muted hover:bg-accent text-xs font-medium transition-colors"
          >
            Retry map
          </button>
        </div>
      </div>
    )
  }

  return (
    <div ref={wrapRef} className="relative h-36 bg-muted/60">
      {!loaded && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-center" aria-hidden="true">
          <MapPin className="w-6 h-6 text-primary animate-pulse" />
          <p className="text-[11px] opacity-70 tabular-nums">{coords}</p>
        </div>
      )}
      <a href={url} target="_blank" rel="noreferrer" aria-label="Open location in maps" className="block h-full">
        <iframe
          key={attempt}
          title={title}
          src={osmEmbedUrl(lat, lon)}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => {
            loadedRef.current = true
            setLoaded(true)
          }}
          onError={() => setFailed(true)}
          className={`relative w-full h-full border-0 pointer-events-none ${grayscale ? 'grayscale-[35%]' : ''}`}
        />
      </a>
    </div>
  )
}
