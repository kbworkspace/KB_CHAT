import { useState } from 'react'
import { Link2, Share2, Copy, Check } from 'lucide-react'

/**
 * Profile share card.
 *
 * Phase 13: the old card sent the profile URL to a third-party QR service
 * to render a QR image — a third-party leak of the user's handle/URL.
 * There is no local QR library or backend QR endpoint in Kronizen yet,
 * so this shares the real profile link only and says so plainly
 * instead of faking a code or leaking the URL.
 */
export default function QRProfile({ username, displayName }: { username: string; displayName?: string }) {
  const [msg, setMsg] = useState<string | null>(null)
  const profileUrl = `${window.location.origin}/u/${username}`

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
      <span className="profile-share-icon" aria-hidden="true"><Link2 className="w-5 h-5" /></span>
      <p className="text-sm font-semibold">{displayName || username}</p>
      <p className="text-xs text-muted-foreground">@{username}</p>
      <p className="profile-share-url">{profileUrl}</p>
      <p className="text-xs text-muted-foreground text-center">
        Share this link so people can find you. A scannable QR code is not available yet.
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
