import { useEffect } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { stashPendingProfile } from '../utils/invite'
import { UserPlus } from 'lucide-react'
import { UserProfilePanel } from '../components/UserProfilePanel'

/**
 * Public profile entry (PE-1A). QR codes and shared links point here.
 * Logged out: explain + stash destination, offer login/signup.
 * Logged in (Phase 28): the full UserProfilePanel — status, joined,
 * share/QR, common groups, block/report — with page navigation
 * callbacks. Invalid names get the panel's honest error + retry.
 */
export default function UserPage() {
  const { username } = useParams()
  const { user: me, initialized } = useAuthStore()
  const nav = useNavigate()

  const name = (username || '').trim().replace(/^@+/, '')

  useEffect(() => {
    if (initialized && !me && name) stashPendingProfile(name)
  }, [name, me, initialized])

  if (!initialized) {
    return (
      <div className="kz29-panel min-h-screen flex items-center justify-center px-6">
        <div role="status" aria-busy="true" className="kz29-skeleton w-full max-w-sm p-6 text-center">
          <p className="text-muted-foreground text-sm">Loading…</p>
        </div>
      </div>
    )
  }

  if (!me) {
    return (
      <div className="kz29-panel min-h-screen flex items-center justify-center px-6 py-6">
        <div className="kz29-card w-full max-w-sm text-center" style={{ padding: 24 }}>
          <div className="kz29-avatar-ring w-16 h-16 kryzen-accent-gradient flex items-center justify-center mx-auto mb-4" aria-hidden="true">
            <UserPlus className="w-8 h-8 text-white" />
          </div>
          <h1 className="kz29-chip kz29-chip-gold justify-center max-w-full break-all text-base mb-3" style={{ minHeight: 40 }}>@{name || '…'}</h1>
          <p className="text-muted-foreground mb-6 text-sm">
            Log in or create a Kronizen account to view this profile and start chatting.
          </p>
          <div className="flex gap-2">
            <button onClick={() => nav('/login')} className="kz29-cta flex-1 text-[15px]">
              Log in
            </button>
            <button onClick={() => nav('/signup')} style={{ minHeight: 50 }} className="kz29-chip justify-center flex-1 font-bold text-[15px]">
              Sign up
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!name) {
    return (
      <div className="kz29-panel min-h-screen flex items-center justify-center px-6 py-6">
        <div className="kz29-empty w-full max-w-sm" style={{ padding: 24 }}>
          <UserPlus aria-hidden="true" />
          <h1 className="text-2xl font-bold tracking-tight mb-2">Profile not found</h1>
          <p className="text-muted-foreground mb-6">This profile link is broken.</p>
          <button onClick={() => nav('/chat')} className="kz29-cta px-6">
            Back to chats
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="kz29-panel h-[100dvh] flex justify-center overflow-hidden" style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}>
      <div className="w-full max-w-xl h-full border-x border-border">
        <UserProfilePanel
          username={name}
          onClose={() => nav('/chat')}
          onJump={(cid) => nav(`/chat?conv=${cid}`)}
          onEditOwn={() => nav('/settings')}
        />
      </div>
    </div>
  )
}
