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
      <div className="min-h-screen flex items-center justify-center bg-background px-6">
        <p className="text-muted-foreground text-sm">Loading…</p>
      </div>
    )
  }

  if (!me) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-6">
        <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 text-center">
          <div className="w-16 h-16 rounded-2xl kryzen-accent-gradient flex items-center justify-center mx-auto mb-4">
            <UserPlus className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-bold mb-2">@{name || '…'}</h1>
          <p className="text-muted-foreground mb-6 text-sm">
            Log in or create a Kronizen account to view this profile and start chatting.
          </p>
          <div className="flex gap-2">
            <button onClick={() => nav('/login')} className="flex-1 py-3 rounded-2xl btn-primary font-bold text-[15px] min-h-[44px]">
              Log in
            </button>
            <button onClick={() => nav('/signup')} className="flex-1 py-3 rounded-2xl btn-secondary font-bold text-[15px] min-h-[44px]">
              Sign up
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!name) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background px-6">
        <div className="w-full max-w-sm rounded-3xl border border-border bg-card p-6 text-center">
          <h1 className="text-2xl font-bold mb-2">Profile not found</h1>
          <p className="text-muted-foreground mb-6">This profile link is broken.</p>
          <button onClick={() => nav('/chat')} className="text-primary hover:underline font-medium min-h-[44px]">
            Back to chats
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="h-[100dvh] bg-background flex justify-center" style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}>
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
