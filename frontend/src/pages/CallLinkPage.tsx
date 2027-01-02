import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { callsApi } from '../services/api'
import { callLinkExpiryLabel, type CallLink } from '../utils/calls'
import { Phone, Video } from 'lucide-react'

/**
 * Call-link landing (Phase 24): preview first, ring only on tap —
 * opening a link never calls anyone by itself. Logged-out visitors
 * stash the token and resume here after login (App PublicOnly).
 * Joining rings the host and hands the live call to ChatPage via
 * kb_pending_call, which opens the normal outgoing call screen.
 */
export default function CallLinkPage() {
  const { token } = useParams()
  const { user, initialized } = useAuthStore()
  const nav = useNavigate()
  const [preview, setPreview] = useState<CallLink | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const loadPreview = useCallback(() => {
    if (!token) {
      setError('This call link is broken.')
      return () => {}
    }
    let live = true
    setError(null)
    callsApi
      .previewLink(token)
      .then((r: any) => {
        if (!live) return
        if (r?.success && r.data && typeof r.data === 'object' && r.data.state) setPreview(r.data)
        else setError('This call link does not exist.')
      })
      .catch((e: any) => {
        if (live) setError(e?.response?.data?.detail || 'Could not load this call link. Try again.')
      })
    return () => {
      live = false
    }
  }, [token])
  useEffect(loadPreview, [loadPreview])

  const isOwn = !!user && !!preview?.host && preview.host.username === user.username
  const hostName = preview?.host?.display_name || preview?.host?.username || 'them'
  const isVideo = preview?.call_type === 'video'

  const callHost = async () => {
    if (!token || !preview || busy) return
    if (!user) {
      try {
        localStorage.setItem('kb_pending_call_link', token)
      } catch {}
      nav('/login')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const r: any = await callsApi.joinLink(token)
      if (!r?.success || !r.data?.id || !r.data?.host?.id) {
        throw new Error(r?.message || 'Could not place the call.')
      }
      try {
        localStorage.setItem(
          'kb_pending_call',
          JSON.stringify({
            callId: r.data.id,
            type: r.data.call_type === 'video' ? 'video' : 'voice',
            peerId: r.data.host.id,
            peerName: r.data.host.display_name || r.data.host.username,
            peerAvatar: r.data.host.avatar_url || null,
          }),
        )
        localStorage.removeItem('kb_pending_call_link')
      } catch {}
      nav('/chat')
    } catch (e: any) {
      setError(e?.response?.data?.detail || e?.message || 'Could not place the call. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="text-center max-w-sm">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-700 flex items-center justify-center mx-auto mb-4 overflow-hidden">
          {preview?.host?.avatar_url ? (
            <img src={preview.host.avatar_url} alt="" className="w-full h-full object-cover" />
          ) : isVideo ? (
            <Video className="w-8 h-8 text-white" aria-hidden="true" />
          ) : (
            <Phone className="w-8 h-8 text-white" aria-hidden="true" />
          )}
        </div>
        {preview && preview.state !== 'active' ? (
          <>
            <h1 className="text-2xl font-bold mb-2">
              This call link {preview.state === 'expired' ? 'has expired' : 'was revoked'}
            </h1>
            <p className="text-muted-foreground mb-6">
              Ask {hostName} for a new link if you still want to call.
            </p>
            <Link to="/chat" className="text-primary hover:underline font-medium">
              Back to Kronizen
            </Link>
          </>
        ) : error && !preview ? (
          <>
            <h1 className="text-2xl font-bold mb-2">Can’t open call link</h1>
            <p className="text-muted-foreground mb-6" role="alert">{error}</p>
            <div className="flex flex-col items-center gap-3">
              {token && (
                <button
                  type="button"
                  onClick={loadPreview}
                  className="min-h-[44px] px-6 rounded-full bg-primary text-primary-foreground font-semibold"
                >
                  Try again
                </button>
              )}
              <Link to="/chat" className="text-primary hover:underline font-medium min-h-[44px] inline-flex items-center">
                Back to Kronizen
              </Link>
            </div>
          </>
        ) : preview ? (
          <>
            <h1 className="text-2xl font-bold mb-2">
              {isOwn ? 'Your call link' : `${isVideo ? 'Video' : 'Voice'} call ${hostName}`}
            </h1>
            <p className="text-muted-foreground mb-2">
              {isOwn
                ? 'Share this link and people can ring you from it. You can revoke it in Calls.'
                : `${hostName} shared this link so you can call them on Kronizen. Nothing rings until you tap Call.`}
            </p>
            <p className="text-sm text-muted-foreground mb-6">{callLinkExpiryLabel(preview)}</p>
            {error && (
              <p role="alert" className="text-sm mb-4">
                {error}
              </p>
            )}
            {isOwn ? (
              <Link
                to="/chat"
                className="inline-flex min-h-[44px] items-center px-6 rounded-full bg-primary text-primary-foreground font-semibold"
              >
                Open Kronizen
              </Link>
            ) : (
              <button
                type="button"
                disabled={busy || !initialized}
                onClick={() => void callHost()}
                className="min-h-[44px] px-6 rounded-full bg-primary text-primary-foreground font-semibold disabled:opacity-50"
              >
                {busy ? 'Calling…' : user ? `Call ${hostName}` : 'Log in to call'}
              </button>
            )}
          </>
        ) : (
          <>
            <h1 className="text-2xl font-bold mb-2">Opening call link…</h1>
            <p className="text-muted-foreground" role="status" aria-live="polite">One moment.</p>
          </>
        )}
      </div>
    </div>
  )
}
