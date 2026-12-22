import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { communityApi } from '../services/api'
import { Users } from 'lucide-react'

/**
 * Community invite landing (Phase 21): preview first, join on tap —
 * never auto-join from a link. Logged-out visitors stash the code and
 * resume here after login (App PublicOnly).
 */
export default function CommunityInvitePage() {
  const { code } = useParams()
  const { user, initialized } = useAuthStore()
  const nav = useNavigate()
  const [preview, setPreview] = useState<any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!initialized) return
    if (!code) {
      setError('This invite link is broken.')
      return
    }
    if (!user) {
      try {
        localStorage.setItem('kb_pending_community_invite', code)
      } catch {}
      nav('/login')
      return
    }
    let live = true
    communityApi
      .invitePreview(code)
      .then((r: any) => {
        if (!live) return
        if (r?.success && r.data) setPreview(r.data)
        else setError(r?.message || 'This invite link is invalid or expired.')
      })
      .catch((e: any) => {
        if (live) {
          setError(
            e?.response?.data?.detail || 'This invite link is invalid or expired.',
          )
        }
      })
    return () => {
      live = false
    }
  }, [code, user, initialized, nav])

  const join = async () => {
    if (!code || busy) return
    setBusy(true)
    try {
      const r: any = await communityApi.joinInvite(code)
      if (r?.success) {
        try {
          localStorage.removeItem('kb_pending_community_invite')
        } catch {}
        nav('/chat')
      } else {
        setError(r?.message || 'Could not join this community.')
      }
    } catch (e: any) {
      setError(e?.response?.data?.detail || 'Could not join this community.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="text-center max-w-sm">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-700 flex items-center justify-center mx-auto mb-4 overflow-hidden">
          {preview?.avatar_url ? (
            <img src={preview.avatar_url} alt="" className="w-full h-full object-cover" />
          ) : (
            <Users className="w-8 h-8 text-white" />
          )}
        </div>
        {error ? (
          <>
            <h1 className="text-2xl font-bold mb-2">Can’t join community</h1>
            <p className="text-muted-foreground mb-6">{error}</p>
            <Link to="/chat" className="text-primary hover:underline font-medium">
              Back to Kronizen
            </Link>
          </>
        ) : preview ? (
          <>
            <h1 className="text-2xl font-bold mb-2">{preview.name}</h1>
            <p className="text-muted-foreground mb-2">
              {preview.description || 'You are invited to join this community.'}
            </p>
            <p className="text-sm text-muted-foreground mb-6">
              {preview.member_count} {preview.member_count === 1 ? 'member' : 'members'}
              {preview.category ? ` · ${preview.category}` : ''}
              {preview.is_public ? ' · Public' : ' · Private'}
            </p>
            {preview.rules && (
              <p className="text-sm text-muted-foreground mb-6 whitespace-pre-line">
                {preview.rules}
              </p>
            )}
            {preview.joined ? (
              <Link to="/chat" className="text-primary hover:underline font-medium">
                You are already a member — open Kronizen
              </Link>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={join}
                className="min-h-[44px] px-6 rounded-full bg-primary text-primary-foreground font-semibold disabled:opacity-50"
              >
                {busy ? 'Joining…' : `Join ${preview.name}`}
              </button>
            )}
          </>
        ) : (
          <>
            <h1 className="text-2xl font-bold mb-2">Opening invite…</h1>
            <p className="text-muted-foreground">One moment.</p>
          </>
        )}
      </div>
    </div>
  )
}
