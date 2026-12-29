import { useEffect, useRef, useState } from 'react'
import { BrandLogo } from './BrandLogo'

/**
 * Branded cold-start splash: the Kronizen bird, wordmark and tagline, light sweep
 * across it and a slim gold loading bar. Fades out on its own; App unmounts
 * it via onDone. Respects prefers-reduced-motion via the global CSS
 * kill-switch in index.css.
 *
 * Phase 19 (cold start): `ready` is auth-init completion. On a warm load
 * init finishes inside the intro and behaviour is unchanged (leave at
 * ~350ms, gone ~600ms (Phase 44: no artificial 2.45s wait)). On a Render free-tier cold start the shell/JS
 * can paint long before the API answers, so while not ready the splash
 * stays up instead of revealing a bare "Initializing..." spinner: after
 * ~4s it says honestly that the free server is waking (up to a minute),
 * and after ~15s it offers a Retry (reload) while keeping the waiting
 * text. The moment init completes, the splash fades out.
 */
export function BootSplash({ onDone: onDoneProp, ready = true }: { onDone: () => void; ready?: boolean }) {
  const [leaving, setLeaving] = useState(false)
  const [stage, setStage] = useState<'intro' | 'waking' | 'retry'>('intro')
  const readyRef = useRef(ready)
  readyRef.current = ready
  const startRef = useRef(Date.now())
  const doneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Fade out (450ms, matching .boot-leaving) then unmount via onDone.
  // Idempotent: intro timers and the ready flip can both ask.
  const beginLeaveRef = useRef(() => {})
  beginLeaveRef.current = () => {
    if (doneTimerRef.current) return
    setLeaving(true)
    doneTimerRef.current = setTimeout(onDoneProp, 250)
  }

  useEffect(() => {
    // Intro timers keep their original shape; while auth init is still
    // pending (cold start) they become no-ops — the leaving class is
    // gated on `ready` below and this onDone wrapper re-checks it — so
    // the splash holds until init lands instead of expiring at 2450ms.
    const onDone = () => { if (readyRef.current) onDoneProp() }
    const t1 = setTimeout(() => setLeaving(true), 350)
    const t2 = setTimeout(onDone, 600)
    const t3 = setTimeout(() => { if (!readyRef.current) setStage('waking') }, 4000)
    const t4 = setTimeout(() => { if (!readyRef.current) setStage('retry') }, 15000)
    // Phase 15.3: the splash is opaque (z-9999) but pointer-events-none,
    // so a first press right after load reached the app and opened e.g.
    // the row Actions menu UNDER the splash (menu z-85) — invisible, and
    // a retry press then closed it, reading as "first click did nothing".
    // Any real interaction dismisses the splash immediately, before the
    // press's click lands, so the result is visible deterministically.
    // Phase 19 exception: the Retry button itself — dismissing on its
    // pointerdown/keydown would unmount it before the click/activation
    // lands and the reload would never happen.
    const isRetry = (e: Event) =>
      e.target instanceof Element && !!e.target.closest('[data-boot-retry]')
    const dismiss = (e: Event) => { if (!isRetry(e)) onDoneProp() }
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('keydown', dismiss, true)
    return () => {
      clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); clearTimeout(t4)
      if (doneTimerRef.current) clearTimeout(doneTimerRef.current)
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('keydown', dismiss, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onDoneProp])

  // Init finished after the intro window (cold start): fade out now
  // instead of waiting for a timer that already passed.
  useEffect(() => {
    if (ready && Date.now() - startRef.current >= 350) beginLeaveRef.current()
  }, [ready])

  const waking = stage !== 'intro'

  return (
    <div
      className={`boot-overlay ${leaving && ready ? 'boot-leaving' : ''}`}
      aria-hidden={waking ? undefined : true}
    >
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
      {waking && (
        <div
          role="status"
          aria-live="polite"
          style={{
            marginTop: 22, maxWidth: 320, padding: '0 20px', textAlign: 'center',
            fontSize: 14, lineHeight: 1.55, color: '#b8b8c7',
          }}
        >
          Waking Kronizen… the free server can take up to a minute on first visit.
          {stage === 'retry' && (
            <div style={{ marginTop: 16 }}>
              <button
                type="button"
                data-boot-retry="true"
                onClick={() => window.location.reload()}
                style={{
                  // The overlay is pointer-events-none (Phase 15.2/15.3);
                  // the button opts back in so it is actually clickable.
                  pointerEvents: 'auto',
                  minHeight: 44, padding: '0 22px', border: 0, borderRadius: 12,
                  background: '#fff', color: '#111', fontSize: 14,
                  fontWeight: 650, cursor: 'pointer',
                }}
              >
                Retry
              </button>
              <div style={{ marginTop: 10, fontSize: 12.5 }}>
                Still waiting is fine too — it will open on its own.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
