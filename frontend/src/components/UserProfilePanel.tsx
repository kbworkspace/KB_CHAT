import { useEffect, useState } from 'react'
import {
  Ban, CalendarDays, Flag, MessageCircle, Pencil, Phone, QrCode,
  Share2, Users, Video, X,
} from 'lucide-react'
import { blockApi, convApi, usersApi } from '../services/api'
import type { UserProfile } from '../types'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import { useToastStore } from '../store/toast'
import { formatLastSeen, initials, plural } from '../utils/format'
import { displayAbout } from '../utils/aboutText'
import { shareText } from '../utils/share'
import { joinedLabel } from '../utils/profile'
import { useEscapeKey } from '../hooks/useDismiss'
import { ConfirmDialog } from './ConfirmDialog'
import { ReportDialog } from './ReportDialog'
import QRProfile from './QRProfile'
import { InfoSection, MuteChips, QuickAction } from './chatInfoBits'

export type ProfileCallTarget = {
  peerId: number
  peerName: string
  peerAvatar?: string | null
  conversationId: number | null
  type: 'voice' | 'video'
}

/**
 * Phase 28: view another person's profile (or your own).
 * Data: GET /api/users/{username} enriched contract — is_self,
 * blocked_by_me / has_blocked_me (minimal profile when blocked either
 * way), status_message, active_status_count, conversation_id and
 * common groups/communities/channels.
 */
export function UserProfilePanel({ username, onClose, onJump, onChat, onCallBack, onEditOwn }: {
  username: string
  onClose: () => void
  /** Open an existing conversation (DM or a common group). */
  onJump?: (conversationId: number) => void
  /** Fallback when there is no onJump: start a chat with this user. */
  onChat?: (user: UserProfile) => void
  onCallBack?: (target: ProfileCallTarget) => void
  /** Own profile: open ProfilePanel/settings instead of message/block. */
  onEditOwn?: () => void
}) {
  const me = useAuthStore((s) => s.user)
  const toast = useToastStore((s) => s.push)
  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [showPhoto, setShowPhoto] = useState(false)
  const [showQr, setShowQr] = useState(false)
  const [showReport, setShowReport] = useState(false)
  const [confirmBlock, setConfirmBlock] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  // Full-photo lightbox: Escape closes ONLY the photo (capture-phase
  // stack in useEscapeKey stops it reaching the sheet/panel handlers).
  useEscapeKey(() => setShowPhoto(false), showPhoto)

  useEffect(() => {
    let live = true
    setProfile(null)
    setError(null)
    setMsg(null)
    setShowQr(false)
    usersApi.getByUsername(username)
      .then((r: any) => {
        if (!live) return
        if (r?.success && r.data) setProfile(r.data)
        else setError(r?.message || `No Kronizen user named "@${username}".`)
      })
      .catch((e: any) => {
        if (!live) return
        setError(e?.response?.status === 404
          ? `No Kronizen user named "@${username}".`
          : 'Could not load this profile. Check your connection and try again.')
      })
    return () => { live = false }
  }, [username, tick])

  const isSelf = !!profile && (profile.is_self || profile.id === me?.id || profile.username === me?.username)
  const blockedByMe = !!profile?.blocked_by_me
  const hasBlockedMe = !!profile?.has_blocked_me
  const canInteract = !!profile && !isSelf && !blockedByMe && !hasBlockedMe
  const name = profile?.display_name || profile?.username || username
  const joined = joinedLabel(profile?.created_at)
  const hasStatus = (profile?.active_status_count ?? 0) > 0

  // Mute state for an existing DM comes from the loaded conversation
  // list (the profile contract only carries conversation_id).
  const dm = useChatStore((s: any) =>
    profile?.conversation_id
      ? s.conversations.find((c: any) => c.id === profile.conversation_id)
      : undefined,
  )

  const openMessage = async () => {
    if (!profile || busy) return
    if (profile.conversation_id && onJump) { onJump(profile.conversation_id); return }
    if (!onJump && onChat) { onChat(profile); return }
    setBusy(true)
    try {
      const r = await convApi.create({ participant_id: profile.id })
      if (r?.success && r.data?.id) {
        if (onJump) onJump(r.data.id)
        else if (onChat) onChat(profile)
      } else setMsg(r?.message || 'Could not start the chat.')
    } catch (e: any) {
      setMsg(e?.response?.data?.detail || 'Could not start the chat.')
    } finally {
      setBusy(false)
    }
  }

  const call = (type: 'voice' | 'video') => {
    if (!profile || !onCallBack) return
    onCallBack({
      peerId: profile.id,
      peerName: name,
      peerAvatar: profile.avatar_url ?? null,
      conversationId: profile.conversation_id ?? null,
      type,
    })
  }

  const shareProfile = async () => {
    if (!profile) return
    const url = `${window.location.origin}/u/${profile.username}`
    const r = await shareText(`${name} on Kronizen`, `Find ${name} (@${profile.username}) on Kronizen:\n${url}`)
    if (r === 'copied') setMsg('Profile link copied')
    else if (r === 'unsupported') setMsg('Sharing is not supported here — open the QR code to copy the link.')
  }

  const toggleBlock = async () => {
    if (!profile || busy) return
    setBusy(true)
    try {
      const r = blockedByMe ? await blockApi.unblock(profile.id) : await blockApi.block(profile.id)
      if (r?.success === false) throw new Error(r?.message || 'Failed')
      setProfile({ ...profile, blocked_by_me: !blockedByMe })
      setMsg(blockedByMe ? `${name} unblocked` : `${name} blocked`)
      toast(blockedByMe ? `${name} unblocked` : `${name} blocked`, 'success')
    } catch (e: any) {
      setMsg(e?.response?.data?.detail || (blockedByMe ? 'Could not unblock.' : 'Could not block.'))
    } finally {
      setBusy(false)
      setConfirmBlock(false)
    }
  }

  const commonRow = (
    key: string,
    title: string,
    avatarUrl: string | null | undefined,
    meta: string | null,
    onTap?: () => void,
  ) => {
    const inner = (
      <>
        <span className="w-11 h-11 rounded-full kryzen-accent-gradient text-white flex items-center justify-center text-sm font-bold overflow-hidden shrink-0 ring-1 ring-white/15">
          {avatarUrl ? <img src={avatarUrl} alt="" className="w-full h-full object-cover" /> : initials(title)}
        </span>
        <span className="flex-1 min-w-0 text-left">
          <span className="block text-sm font-medium truncate">{title}</span>
          {meta && <span className="block text-xs text-muted-foreground truncate">{meta}</span>}
        </span>
      </>
    )
    return onTap ? (
      <button key={key} type="button" onClick={onTap} className="kz29-row">
        {inner}
      </button>
    ) : (
      <div key={key} className="kz29-row">{inner}</div>
    )
  }

  return (
    <div className="kz29-panel h-full flex flex-col overflow-hidden" role="dialog" aria-modal="true" aria-label={`Profile of ${name}`}>
      <div className="kz29-header flex items-center justify-between px-4 py-2 shrink-0">
        <h2 className="kz29-title">{isSelf ? 'Your profile' : 'Profile'}</h2>
        <button aria-label="Close profile" title="Close" onClick={onClose} className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-muted">
          <X className="w-5 h-5" />
        </button>
      </div>
      {msg && <p role="status" aria-live="polite" style={{ minHeight: 44 }} className="kz29-chip kz29-chip-gold justify-center mx-4 mt-3 px-3 py-2 text-sm text-center shrink-0">{msg}</p>}

      <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 pb-24 space-y-4">
        {!profile && !error && (
          <div role="status" aria-live="polite" aria-busy="true" aria-label="Loading profile" className="space-y-3">
            <div className="kz29-skeleton h-44" />
            <div className="kz29-skeleton h-16" />
            <div className="kz29-skeleton h-16" />
          </div>
        )}
        {error && (
          <div role="alert" className="kz29-empty space-y-3">
            <Users aria-hidden="true" />
            <p className="text-sm text-muted-foreground">{error}</p>
            <button type="button" onClick={() => setTick((n) => n + 1)} className="kz29-cta px-6 text-sm">
              Try again
            </button>
          </div>
        )}

        {profile && (
          <>
            {/* Hero */}
            <div className="kz29-hero flex flex-col items-center">
              <button
                type="button"
                onClick={() => profile.avatar_url && setShowPhoto(true)}
                disabled={!profile.avatar_url}
                aria-label={profile.avatar_url ? `View ${name}'s photo full screen` : `${name} has no profile photo`}
                className={`transition active:scale-95 disabled:active:scale-100 ${
                  hasStatus
                    ? 'rounded-full p-[3px] bg-gradient-to-tr from-emerald-400 via-teal-400 to-sky-500'
                    : 'kz29-avatar-ring'
                }`}
              >
                <span className="block w-24 h-24 rounded-full overflow-hidden kryzen-accent-gradient text-white flex items-center justify-center text-3xl font-bold ring-2 ring-white/30">
                  {profile.avatar_url
                    ? <img src={profile.avatar_url} alt="" className="w-full h-full object-cover" />
                    : initials(name)}
                </span>
              </button>
              {hasStatus && <p className="text-[11px] font-medium text-emerald-600 mt-1.5">Active status</p>}
              <h3 className="text-2xl font-bold tracking-tight mt-3 break-words max-w-full">{name}</h3>
              <p className="kz29-chip kz29-chip-gold mt-1.5 max-w-full break-all">@{profile.username}</p>
              {!blockedByMe && !hasBlockedMe && (
                <p className={`kz29-chip mt-2 ${profile.is_online ? 'text-emerald-500' : 'text-muted-foreground'}`}>
                  <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${profile.is_online ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground/50'}`} />
                  {formatLastSeen(profile.last_seen, profile.is_online)}
                </p>
              )}
              {profile.status_message && (
                <p className="kz29-chip mt-2 px-3 py-1.5 text-sm max-w-full break-words text-center">{profile.status_message}</p>
              )}
              {profile.about && <p className="kz29-card text-sm mt-3 w-full max-w-md break-words">{displayAbout(profile.about)}</p>}
              {joined && (
                <p className="kz29-chip mt-3 text-muted-foreground">
                  <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" /> {joined}
                </p>
              )}
            </div>

            {/* Blocked banners — honest, no fake actions */}
            {blockedByMe && (
              <div role="alert" className="kz29-card kz29-danger text-center space-y-2">
                <span className="kz29-icon-tile mx-auto" aria-hidden="true"><Ban aria-hidden="true" /></span>
                <p className="text-sm font-medium">You blocked {name}.</p>
                <p className="text-xs text-muted-foreground">You won't exchange messages or calls until you unblock them.</p>
                <button type="button" disabled={busy} onClick={() => void toggleBlock()} className="kz29-cta px-6 text-sm">
                  Unblock
                </button>
              </div>
            )}
            {hasBlockedMe && !blockedByMe && (
              <div role="alert" className="kz29-card kz29-danger text-center space-y-2">
                <span className="kz29-icon-tile mx-auto" aria-hidden="true"><Ban aria-hidden="true" /></span>
                <p className="text-sm font-medium">You can't message {name} right now.</p>
                <p className="text-xs text-muted-foreground mt-1">This person has blocked you, so messages and calls won't go through.</p>
              </div>
            )}

            {/* Quick actions */}
            {isSelf ? (
              <div className="kz29-quick" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(56px, 1fr))' }}>
                {onEditOwn && (
                  <QuickAction label="Edit profile" icon={<Pencil className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={onEditOwn} />
                )}
                <QuickAction label="Share" icon={<Share2 className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => void shareProfile()} />
                <QuickAction label="QR code" icon={<QrCode className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => setShowQr((v) => !v)} />
              </div>
            ) : canInteract ? (
              <div className="kz29-quick" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(56px, 1fr))' }}>
                <QuickAction label={busy ? 'Opening…' : 'Message'} icon={<MessageCircle className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => void openMessage()} disabled={busy} />
                {onCallBack && <QuickAction label="Voice" icon={<Phone className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => call('voice')} />}
                {onCallBack && <QuickAction label="Video" icon={<Video className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => call('video')} />}
                <QuickAction label="Share" icon={<Share2 className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => void shareProfile()} />
                <QuickAction label="QR code" icon={<QrCode className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => setShowQr((v) => !v)} />
              </div>
            ) : (
              <div className="kz29-quick" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(56px, 1fr))' }}>
                <QuickAction label="Share" icon={<Share2 className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => void shareProfile()} />
                <QuickAction label="QR code" icon={<QrCode className="w-5 h-5 text-primary" aria-hidden="true" />} onClick={() => setShowQr((v) => !v)} />
              </div>
            )}

            {showQr && (
              <InfoSection title="Profile link & QR">
                <QRProfile username={profile.username} displayName={name} />
              </InfoSection>
            )}

            {/* Mute the existing DM, when there is one */}
            {canInteract && profile.conversation_id && dm && (
              <InfoSection>
                <MuteChips
                  conversationId={profile.conversation_id}
                  isMuted={dm.is_muted}
                  mutedUntil={dm.muted_until}
                  onError={setMsg}
                />
              </InfoSection>
            )}

            {/* Common ground */}
            {!!profile.common_groups?.length && (
              <InfoSection title="Groups in common">
                <div className="kz29-list">
                  {profile.common_groups.map((g) => commonRow(
                    `g-${g.id}`, g.title, g.avatar_url,
                    g.member_count != null ? plural(g.member_count, 'member') : null,
                    onJump ? () => onJump(g.id) : undefined,
                  ))}
                </div>
              </InfoSection>
            )}
            {!!profile.common_communities?.length && (
              <InfoSection title="Communities in common">
                <div className="kz29-list">
                  {profile.common_communities.map((c) => commonRow(`c-${c.id}`, c.name, c.avatar_url, 'Community'))}
                </div>
              </InfoSection>
            )}
            {!!profile.common_channels?.length && (
              <InfoSection title="Channels in common">
                <div className="kz29-list">
                  {profile.common_channels.map((c) => commonRow(`ch-${c.id}`, c.name, c.avatar_url, 'Channel'))}
                </div>
              </InfoSection>
            )}
            {!isSelf && !blockedByMe && !hasBlockedMe &&
              !profile.common_groups?.length && !profile.common_communities?.length && !profile.common_channels?.length && (
              <div className="kz29-empty">
                <Users aria-hidden="true" />
                <p className="text-xs text-muted-foreground">No groups, communities or channels in common yet.</p>
              </div>
            )}

            {/* Danger zone */}
            {!isSelf && (
              <section aria-label="Safety" className="kz29-card space-y-2">
                <h3 className="kz29-section">Safety</h3>
                {!blockedByMe && (
                  <button type="button" onClick={() => setConfirmBlock(true)} className="kz29-row kz29-danger text-destructive text-sm font-medium">
                    <span className="kz29-icon-tile" aria-hidden="true"><Ban aria-hidden="true" /></span> Block {name}
                  </button>
                )}
                <button type="button" onClick={() => setShowReport(true)} className="kz29-row text-sm font-medium">
                  <span className="kz29-icon-tile" aria-hidden="true"><Flag aria-hidden="true" /></span> Report {name}
                </button>
              </section>
            )}
          </>
        )}
      </div>

      {/* Full-photo lightbox */}
      {showPhoto && profile?.avatar_url && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${name}'s profile photo`}
          className="fixed inset-0 z-[80] bg-black/90 backdrop-blur-md flex items-center justify-center p-4"
          onClick={() => setShowPhoto(false)}
        >
          <img src={profile.avatar_url} alt={`${name}'s profile photo`} className="max-w-full max-h-full rounded-3xl object-contain shadow-2xl ring-1 ring-white/20" />
          <button
            type="button"
            autoFocus
            aria-label="Close photo"
            onClick={() => setShowPhoto(false)}
            className="absolute top-4 right-4 w-11 h-11 rounded-full bg-white/10 text-white flex items-center justify-center"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {confirmBlock && profile && (
        <ConfirmDialog
          title={`Block ${name}?`}
          body={`You and ${name} won't exchange messages or calls until you unblock them.`}
          confirmLabel={`Block ${name}`}
          busy={busy}
          onCancel={() => { if (!busy) setConfirmBlock(false) }}
          onConfirm={() => void toggleBlock()}
        />
      )}
      {showReport && profile && (
        <ReportDialog
          targetType="user"
          targetId={profile.id}
          title={`Report ${name}`}
          onClose={() => setShowReport(false)}
        />
      )}
    </div>
  )
}
