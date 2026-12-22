import { useEffect, useState } from 'react'
import { BrandLogo } from './BrandLogo'

/**
 * Branded cold-start splash: the Kronizen bird, wordmark and tagline, light sweep
 * across it and a slim gold loading bar. Fades out on its own; App unmounts
 * it via onDone. Respects prefers-reduced-motion via the global CSS
 * kill-switch in index.css.
 */
export function BootSplash({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    const t1 = setTimeout(() => setLeaving(true), 1950)
    const t2 = setTimeout(onDone, 2450)
    // Phase 15.3: the splash is opaque (z-9999) but pointer-events-none,
    // so a first press right after load reached the app and opened e.g.
    // the row Actions menu UNDER the splash (menu z-85) — invisible, and
    // a retry press then closed it, reading as "first click did nothing".
    // Any real interaction dismisses the splash immediately, before the
    // press's click lands, so the result is visible deterministically.
    const dismiss = () => onDone()
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('keydown', dismiss, true)
    return () => {
      clearTimeout(t1); clearTimeout(t2)
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('keydown', dismiss, true)
    }
  }, [onDone])

  return (
    <div className={`boot-overlay ${leaving ? 'boot-leaving' : ''}`} aria-hidden="true">
      <div className="boot-logo-wrap">
        {/* Phase 16.2: inline SVG, not an external <img>. The external
            kronizen-logo.svg has a viewBox but no intrinsic width/height,
            so with height:auto the img could lay out 275x0 until load
            (seen live on /chat reloads; root only worked from cache).
            Inline BrandLogo paints in the first frame, no load timing. */}
        <div className="boot-logo">
          <BrandLogo size={220} />
        </div>
        <div className="boot-shine" />
      </div>
      <div className="boot-wordmark">Kronizen</div>
      <div className="boot-tagline">Connect. Chat. Share.</div>
      <div className="boot-bar">
        <div className="boot-bar-fill" />
      </div>
    </div>
  )
}
