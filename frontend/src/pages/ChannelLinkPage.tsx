import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { channelApi } from '../services/api'
import { Radio } from 'lucide-react'

/**
 * Channel share-link landing (Phase 23): preview first, follow on tap —
 * never auto-follow from a link. Logged-out visitors stash the channel
 * id and resume here after login (App PublicOnly). Opening stashes the
 * id for ChatPage/ChannelsPanel, which opens the channel in place.
 */
export default function ChannelLinkPage() {
  const { id } = useParams()
  const { user, initialized } = useAuthStore()
  const nav = useNavigate()
  const [preview, setPreview] = useState<any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!initialized) return
    const channelId = Number(id)
    if (!channelId) {
      setError('This channel link is broken.')
      return
    }
    if (!user) {
      try {
        localStorage.setItem('kb_pending_channel', String(channelId))
      } catch {}
      nav('/login')
      return
    }
    let live = true
    channelApi
      .list()
      .then((r: any) => {
        if (!live) return
        const found = (Array.isArray(r?.data) ? r.data : []).find(
          (c: any) => Number(c?.id) === channelId,
        )
        if (found) setPreview(found)
        else setError('This channel does not exist or is no longer available.')
      })
      .catch(() => {
        if (live) setError('Could not load this channel. Try again.')
      })
    return () => {
      live = false
    }
  }, [id, user, initialized, nav])

  const openInApp = () => {
    try {
      localStorage.setItem('kb_open_channel', String(preview.id))
      localStorage.removeItem('kb_pending_channel')
    } catch {}
    nav('/chat')
  }

  const followAndOpen = async () => {
    if (!preview || busy) return
    setBusy(true)
    try {
      const r: any = await channelApi.follow(preview.id)
      if (r?.success) openInApp()
      else setError(r?.message || 'Could not follow this channel.')
    } catch (e: any) {
      setError(e?.response?.data?.detail || 'Could not follow this channel.')
    } finally {
      setBusy(false)
    }
  }

  const canOpen = preview && (preview.is_owner || preview.is_admin || preview.followed)

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="text-center max-w-sm">
        <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-700 flex items-center justify-center mx-auto mb-4 overflow-hidden">
          {preview?.avatar_url ? (
            <img src={preview.avatar_url} alt="" className="w-full h-full object-cover" />
          ) : preview?.icon ? (
            <span className="text-3xl" aria-hidden="true">{preview.icon}</span>
          ) : (
            <Radio className="w-8 h-8 text-white" />
          )}
        </div>
        {error ? (
          <>
            <h1 className="text-2xl font-bold mb-2">Can’t open channel</h1>
            <p className="text-muted-foreground mb-6">{error}</p>
            <Link to="/chat" className="text-primary hover:underline font-medium">
              Back to Kronizen
            </Link>
          </>
        ) : preview ? (
          <>
            <h1 className="text-2xl font-bold mb-2">{preview.name}</h1>
            <p className="text-muted-foreground mb-2">
              {preview.description || 'One-way updates on Kronizen.'}
            </p>
            <p className="text-sm text-muted-foreground mb-6">
              {preview.follower_count} {preview.follower_count === 1 ? 'follower' : 'followers'}
              {' · '}{preview.post_count} {preview.post_count === 1 ? 'post' : 'posts'}
            </p>
            {canOpen ? (
              <button
                type="button"
                onClick={openInApp}
                className="min-h-[44px] px-6 rounded-full bg-primary text-primary-foreground font-semibold"
              >
                Open {preview.name}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={followAndOpen}
                className="min-h-[44px] px-6 rounded-full bg-primary text-primary-foreground font-semibold disabled:opacity-50"
              >
                {busy ? 'Following…' : `Follow ${preview.name}`}
              </button>
            )}
          </>
        ) : (
          <>
            <h1 className="text-2xl font-bold mb-2">Opening channel…</h1>
            <p className="text-muted-foreground">One moment.</p>
          </>
        )}
      </div>
    </div>
  )
}
