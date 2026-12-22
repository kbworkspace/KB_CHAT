import { useEffect, useState } from 'react'
import { Share2, Copy, Check } from 'lucide-react'

/**
 * Profile share card.
 *
 * Phase 17: the QR code is generated locally in the browser with the
 * MIT-licensed `uqr` library (dynamically imported so it stays out of
 * the main bundle). The profile URL never leaves the device to render
 * the code — no third-party QR service is contacted. If generation
 * fails for any reason, the card falls back to the plain link and
 * says so instead of showing a broken or fake code.
 */
export default function QRProfile({ username, displayName }: { username: string; displayName?: string }) {
  const [msg, setMsg] = useState<string | null>(null)
  const [qr, setQr] = useState<{ size: number; path: string } | null>(null)
  const [qrFailed, setQrFailed] = useState(false)
  const profileUrl = `${window.location.origin}/u/${username}`

  useEffect(() => {
    let cancelled = false
    setQr(null)
    setQrFailed(false)
    import('uqr')
      .then(({ encode }) => {
        if (cancelled) return
        // border: 4 gives the standard four-module quiet zone; the SVG
        // paints it white so the code scans on any theme.
        const result = encode(profileUrl, { ecc: 'M', border: 4 })
        let path = ''
        result.data.forEach((row, y) => {
          row.forEach((dark, x) => {
            if (dark) path += `M${x} ${y}h1v1h-1z`
          })
        })
        if (!path) throw new Error('empty QR')
        setQr({ size: result.size, path })
      })
      .catch(() => {
        if (!cancelled) setQrFailed(true)
      })
    return () => { cancelled = true }
  }, [profileUrl])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(profileUrl)
      setMsg('Profile link copied')
    } catch {
      setMsg('Copy failed in this browser — long-press the link to copy it')
    }
  }

  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: `${displayName || username} on Kronizen`, url: profileUrl })
        setMsg(null)
      } catch {
        // User cancelled the share sheet; not an error.
      }
    } else {
      await copy()
    }
  }

  return (
    <div className="profile-share-card">
      {qr ? (
        <span className="profile-qr-wrap">
          <svg
            className="profile-qr-svg"
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            role="img"
            aria-label={`QR code for ${displayName || username}'s Kronizen profile, ${profileUrl}`}
          >
            <rect width={qr.size} height={qr.size} fill="#ffffff" />
            <path d={qr.path} fill="#000000" />
          </svg>
        </span>
      ) : (
        <span className="profile-qr-wrap profile-qr-pending" aria-hidden="true" />
      )}
      <p className="text-sm font-semibold">{displayName || username}</p>
      <p className="text-xs text-muted-foreground">@{username}</p>
      <p className="profile-share-url">{profileUrl}</p>
      <p className="text-xs text-muted-foreground text-center">
        {qrFailed
          ? 'The QR code could not be made on this device — share the link instead so people can find you.'
          : 'Scan the code or share this link so people can find you. The code is made on this device.'}
      </p>
      <div className="flex gap-2 w-full">
        <button type="button" onClick={copy} className="profile-share-btn">
          {msg === 'Profile link copied' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          Copy link
        </button>
        <button type="button" onClick={share} className="profile-share-btn">
          <Share2 className="w-4 h-4" /> Share
        </button>
      </div>
      {msg && <p role="status" aria-live="polite" className="text-xs text-muted-foreground text-center">{msg}</p>}
    </div>
  )
}
