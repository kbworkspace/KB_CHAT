import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import { statusApi, uploadApi, usersApi } from '../services/api'
import { isOnboarded, markOnboarded } from '../utils/invite'
import { UserSearch } from './UserSearch'
import QRProfile from './QRProfile'
import {
  Camera, Check, ChevronDown, CircleUserRound, MessageSquarePlus,
  Share2, Sparkles, X, Zap,
} from 'lucide-react'

export { isOnboarded, markOnboarded }

/**
 * Phase 19 — onboarding checklist for new / empty users.
 *
 * Five first steps with real completion where it is detectable:
 *  1. profile  — avatar_url set AND a non-empty display name (server state)
 *  2. invite   — local flag, set when Copy/Share is tapped on the QR card
 *  3. chat     — conversations count > 0 (store state)
 *  4. ai       — local flag, set when the AI action is tapped
 *  5. status   — statusApi.my() returns a status (persisted as a local flag
 *                once seen, so an expired 24h status still counts as done)
 *
 * Dismissal and flags are per user id in localStorage. The checklist is
 * shown in the first-run modal (ChatPage gates that on no conversations +
 * not onboarded) and embedded in ChatView's welcome area only while the
 * account still has zero conversations — existing users' approved chat
 * home is untouched.
 */

export type ChecklistItemId = 'profile' | 'invite' | 'chat' | 'ai' | 'status'
export type ChecklistFlag = 'invited' | 'aiTried' | 'statusPosted'

const DISMISSED_PREFIX = 'kb_onboarding_checklist_dismissed_'
const FLAG_PREFIX = 'kb_onboarding_flag_'

export function isChecklistDismissed(userId?: number | null): boolean {
  if (!userId) return true
  try {
    return localStorage.getItem(`${DISMISSED_PREFIX}${userId}`) === '1'
  } catch {
    return true
  }
}

export function dismissChecklist(userId?: number | null) {
  if (!userId) return
  try {
    localStorage.setItem(`${DISMISSED_PREFIX}${userId}`, '1')
  } catch {}
}

export function getChecklistFlag(userId: number | null | undefined, flag: ChecklistFlag): boolean {
  if (!userId) return false
  try {
    return localStorage.getItem(`${FLAG_PREFIX}${flag}_${userId}`) === '1'
  } catch {
    return false
  }
}

export function setChecklistFlag(userId: number | null | undefined, flag: ChecklistFlag) {
  if (!userId) return
  try {
    localStorage.setItem(`${FLAG_PREFIX}${flag}_${userId}`, '1')
  } catch {}
}

export interface ChecklistInput {
  displayName?: string | null
  avatarUrl?: string | null
  conversationsCount: number
  invited: boolean
  aiTried: boolean
  hasStatus: boolean
}

/** Pure completion logic — unit-tested in phase19Onboarding.test.ts. */
export function computeChecklistDone(input: ChecklistInput): Record<ChecklistItemId, boolean> {
  return {
    profile: !!(input.avatarUrl && input.displayName && input.displayName.trim()),
    invite: !!input.invited,
    chat: input.conversationsCount > 0,
    ai: !!input.aiTried,
    status: !!input.hasStatus,
  }
}

export function checklistProgress(done: Record<ChecklistItemId, boolean>): { done: number; total: number } {
  const values = Object.values(done)
  return { done: values.filter(Boolean).length, total: values.length }
}

export interface OnboardingChecklistProps {
  /** Open the full profile panel (ChatView passes its onProfile). Optional:
   *  without it the profile step still works inline (name + photo upload). */
  onOpenProfile?: () => void
  /** Open the status panel. ChatPage does not pass this yet — without it the
   *  status step shows where Status lives and dispatches 'kb:open-status'
   *  for a future listener. Needed ChatPage wiring:
   *  onOpenStatus={() => { closeAllPanels(); setShowStatus(true) }} */
  onOpenStatus?: () => void
  onMobileViewChange?: (view: 'list' | 'chat') => void
  /** Called before leaving for AI / status / a started chat (modal closes). */
  onBeforeLeave?: () => void
  /** Called when the checklist itself is dismissed (modal closes too). */
  onDismiss?: () => void
  /** Welcome-area embedding: render only while conversations are empty. */
  requireEmpty?: boolean
}

export function OnboardingChecklist({
  onOpenProfile, onOpenStatus, onMobileViewChange, onBeforeLeave, onDismiss, requireEmpty,
}: OnboardingChecklistProps) {
  const { user, setUser } = useAuthStore()
  const conversationsCount = useChatStore((s: any) => s.conversations.length)
  const loadingConvs = useChatStore((s: any) => s.loadingConvs)
  const nav = useNavigate()

  const [dismissed, setDismissed] = useState(() => isChecklistDismissed(user?.id))
  const [expanded, setExpanded] = useState<ChecklistItemId | null>(null)
  const [name, setName] = useState(user?.display_name || '')
  const [savingName, setSavingName] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [profileMsg, setProfileMsg] = useState<string | null>(null)
  const [busyChat, setBusyChat] = useState(false)
  const [invited, setInvited] = useState(() => getChecklistFlag(user?.id, 'invited'))
  const [aiTried, setAiTried] = useState(() => getChecklistFlag(user?.id, 'aiTried'))
  const [hasStatus, setHasStatus] = useState(() => getChecklistFlag(user?.id, 'statusPosted'))
  const avatarInputRef = useRef<HTMLInputElement>(null)

  // Real status detection: a live status from the server counts, and is
  // persisted so it still counts after the status expires.
  useEffect(() => {
    if (!user?.id || hasStatus) return
    let live = true
    statusApi.my()
      .then((res: any) => {
        if (live && res?.success && Array.isArray(res.data) && res.data.length > 0) {
          setChecklistFlag(user.id, 'statusPosted')
          setHasStatus(true)
        }
      })
      .catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id])

  if (!user || dismissed) return null
  // Never flash on the approved home of an existing user: while the
  // conversation list is still loading we don't know it is empty yet.
  if (requireEmpty && (loadingConvs || conversationsCount > 0)) return null

  const done = computeChecklistDone({
    displayName: user.display_name,
    avatarUrl: user.avatar_url,
    conversationsCount,
    invited,
    aiTried,
    hasStatus,
  })
  const progress = checklistProgress(done)
  const allDone = progress.done === progress.total

  const dismiss = () => {
    dismissChecklist(user.id)
    markOnboarded(user.id)
    setDismissed(true)
    onDismiss?.()
  }

  const toggle = (id: ChecklistItemId) =>
    setExpanded((cur) => (cur === id ? null : id))

  const saveName = async () => {
    const next = name.trim()
    if (!next || next === user.display_name || savingName) return
    setSavingName(true)
    setProfileMsg(null)
    try {
      const res = await usersApi.updateMe({ display_name: next })
      if (res.success) setUser(res.data)
      else setProfileMsg('Name could not be saved — try again.')
    } catch {
      setProfileMsg('Name could not be saved — check your connection.')
    } finally {
      setSavingName(false)
    }
  }

  const uploadPhoto = async (file: File | undefined) => {
    if (!file || uploading) return
    setUploading(true)
    setProfileMsg(null)
    try {
      const res = await uploadApi.avatar(file)
      if (res.success && res.data?.avatar_url) {
        setUser({ ...user, avatar_url: res.data.avatar_url })
      } else {
        setProfileMsg(res.message || 'Photo could not be uploaded.')
      }
    } catch {
      setProfileMsg('Photo could not be uploaded — check your connection.')
    } finally {
      setUploading(false)
    }
  }

  const startChat = async (u: any) => {
    if (busyChat) return
    setBusyChat(true)
    try {
      const { convApi } = await import('../services/api')
      const res = await convApi.create({ participant_username: u.username })
      if (res.success) {
        const st = useChatStore.getState()
        await st.fetchConversations()
        st.setCurrent(res.data.id)
        await st.fetchMessages(res.data.id)
        onMobileViewChange?.('chat')
        onBeforeLeave?.()
      }
    } catch {}
    finally {
      setBusyChat(false)
    }
  }

  const tryAi = () => {
    setChecklistFlag(user.id, 'aiTried')
    setAiTried(true)
    onBeforeLeave?.()
    nav('/ai')
  }

  const postStatus = () => {
    if (onOpenStatus) {
      onBeforeLeave?.()
      onOpenStatus()
    } else {
      // No ChatPage wiring yet: still dispatch for a future listener, and
      // expand the hint telling the user where Status lives.
      try { window.dispatchEvent(new Event('kb:open-status')) } catch {}
      toggle('status')
    }
  }

  const profileHint = done.profile
    ? 'Photo and name are set'
    : !user.avatar_url && !(user.display_name || '').trim()
      ? 'Add a photo and your name'
      : !user.avatar_url
        ? 'Add a profile photo'
        : 'Add your display name'

  const items: {
    id: ChecklistItemId
    icon: typeof Sparkles
    label: string
    desc: string
    onClick: () => void
    expandable: boolean
  }[] = [
    {
      id: 'profile', icon: CircleUserRound, label: 'Set your profile photo & name',
      desc: profileHint, onClick: () => toggle('profile'), expandable: true,
    },
    {
      id: 'invite', icon: Share2, label: 'Invite a friend',
      desc: done.invite ? 'Invite link shared' : 'Share your link or QR code',
      onClick: () => toggle('invite'), expandable: true,
    },
    {
      id: 'chat', icon: MessageSquarePlus, label: 'Start your first chat',
      desc: done.chat ? 'You have a conversation going' : 'Find someone by name or username',
      onClick: () => toggle('chat'), expandable: true,
    },
    {
      id: 'ai', icon: Sparkles, label: 'Try Kronizen AI',
      desc: done.ai ? 'You have tried the AI' : 'Ask anything — answers, summaries, images',
      onClick: tryAi, expandable: false,
    },
    {
      id: 'status', icon: Zap, label: 'Post a status',
      desc: done.status ? 'Status posted' : 'Share a moment for 24 hours',
      onClick: postStatus, expandable: !onOpenStatus,
    },
  ]

  return (
    <section
      aria-label="Getting started checklist"
      className="w-full text-left rounded-3xl bg-card border border-border p-4 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <h2 className="font-extrabold tracking-tight text-base">
            {allDone ? "You're all set ✨" : 'Get started on Kronizen'}
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5" role="status">
            {progress.done} of {progress.total} done
          </p>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss checklist"
          className="btn-icon shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-muted"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div
        className="h-1.5 rounded-full bg-muted mt-3 overflow-hidden"
        role="progressbar"
        aria-valuenow={progress.done}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-label={`${progress.done} of ${progress.total} steps done`}
      >
        <div
          className="h-full kryzen-accent-gradient transition-all"
          style={{ width: `${(progress.done / progress.total) * 100}%` }}
        />
      </div>

      <ul className="grid gap-2 mt-4">
        {items.map(({ id, icon: Icon, label, desc, onClick, expandable }) => (
          <li key={id} className="rounded-2xl bg-muted/60 overflow-hidden">
            <button
              type="button"
              onClick={onClick}
              aria-expanded={expandable ? expanded === id : undefined}
              className="w-full flex items-center gap-3 p-3.5 text-left min-h-[44px] hover:bg-accent transition"
            >
              <span
                aria-hidden="true"
                className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                  done[id] ? 'kryzen-accent-gradient text-white' : 'bg-background text-muted-foreground'
                }`}
              >
                {done[id] ? <Check className="w-4 h-4" /> : <Icon className="w-4 h-4" />}
              </span>
              <span className="flex-1 min-w-0">
                <span className={`block font-bold text-sm ${done[id] ? 'line-through opacity-70' : ''}`}>
                  {label}
                </span>
                <span className="block text-xs text-muted-foreground">{desc}</span>
              </span>
              {expandable && (
                <ChevronDown
                  aria-hidden="true"
                  className={`w-4 h-4 shrink-0 text-muted-foreground transition-transform ${expanded === id ? 'rotate-180' : ''}`}
                />
              )}
            </button>

            {expanded === id && id === 'profile' && (
              <div className="px-3.5 pb-4 pt-1">
                <div className="flex items-center gap-3">
                  {user.avatar_url ? (
                    <img
                      src={user.avatar_url}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="w-14 h-14 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <span aria-hidden="true" className="w-14 h-14 rounded-full gradient-primary flex items-center justify-center text-white font-bold shrink-0">
                      {(user.display_name || user.username || '?')[0].toUpperCase()}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => avatarInputRef.current?.click()}
                    className="flex items-center gap-1.5 text-sm px-4 rounded-full bg-primary text-primary-foreground font-medium min-h-[44px] disabled:opacity-60"
                  >
                    <Camera className="w-4 h-4" />
                    {uploading ? 'Uploading…' : user.avatar_url ? 'Change photo' : 'Upload photo'}
                  </button>
                  <input
                    ref={avatarInputRef}
                    type="file"
                    className="hidden"
                    accept="image/*"
                    aria-hidden="true"
                    tabIndex={-1}
                    onChange={(e) => { void uploadPhoto(e.target.files?.[0]); e.target.value = '' }}
                  />
                </div>
                <label className="block text-[13px] font-semibold text-muted-foreground mt-4 mb-1.5">
                  Your display name
                </label>
                <div className="flex gap-2">
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Morgan"
                    autoComplete="name"
                    className="auth-input flex-1 min-w-0 px-4 py-3 outline-none text-sm"
                  />
                  <button
                    type="button"
                    onClick={saveName}
                    disabled={savingName || !name.trim() || name.trim() === user.display_name}
                    className="px-4 rounded-2xl btn-secondary font-bold text-sm min-h-[44px] disabled:opacity-60 shrink-0"
                  >
                    {savingName ? 'Saving…' : 'Save'}
                  </button>
                </div>
                {profileMsg && (
                  <p role="alert" className="text-xs text-destructive mt-2">{profileMsg}</p>
                )}
                {onOpenProfile && (
                  <button
                    type="button"
                    onClick={onOpenProfile}
                    className="mt-2 py-2 text-xs text-muted-foreground hover:underline min-h-[44px]"
                  >
                    Open full profile
                  </button>
                )}
              </div>
            )}

            {expanded === id && id === 'invite' && (
              <div
                className="px-3.5 pb-4 pt-1"
                // QRProfile's Copy/Share buttons are the only buttons in
                // here; tapping one is the detectable "invited" moment.
                onClickCapture={(e) => {
                  if ((e.target as HTMLElement).closest('button')) {
                    setChecklistFlag(user.id, 'invited')
                    setInvited(true)
                  }
                }}
              >
                <QRProfile username={user.username} displayName={user.display_name} />
              </div>
            )}

            {expanded === id && id === 'chat' && (
              <div className="pb-3">
                <UserSearch onSelect={startChat} />
                {busyChat && <p className="text-xs text-muted-foreground px-3.5">Opening chat…</p>}
              </div>
            )}

            {expanded === id && id === 'status' && !onOpenStatus && (
              <p className="px-3.5 pb-4 pt-1 text-xs text-muted-foreground leading-relaxed">
                Open <strong>Status</strong> from the bottom bar (or the side rail on
                desktop), then tap the + button to post your first status.
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * First-run modal (PE-1C trigger, unchanged): ChatPage shows this once for
 * accounts with no conversations that have not finished onboarding.
 * Phase 19 replaces the 3-step tour with the checklist above. Closing the
 * modal marks onboarding done; the checklist itself stays available in the
 * empty welcome area until dismissed there or completed.
 *
 * Optional props (ChatPage unchanged today): onOpenProfile / onOpenStatus.
 * Status wiring still needed in ChatPage:
 *   <OnboardingPanel ... onOpenStatus={() => { closeAllPanels(); setShowStatus(true) }} />
 */
export function OnboardingPanel({ onDone, onMobileViewChange, onOpenProfile, onOpenStatus }: {
  onDone: () => void
  onMobileViewChange: (view: 'list' | 'chat') => void
  onOpenProfile?: () => void
  onOpenStatus?: () => void
}) {
  const { user } = useAuthStore()

  const done = () => {
    markOnboarded(user?.id)
    onDone()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-6" role="dialog" aria-modal="true" aria-label="Welcome to Kronizen">
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-card border border-border p-5 sm:p-6 max-h-[92vh] overflow-y-auto">
        <h2 className="text-2xl font-extrabold tracking-tight">Welcome to Kronizen 🎉</h2>
        <p className="text-muted-foreground mt-2 mb-4 text-sm leading-relaxed">
          Groups, channels and an AI assistant in one place. Five quick steps
          make it yours — do any of them now, or skip and explore first.
        </p>

        <OnboardingChecklist
          onOpenProfile={onOpenProfile}
          onOpenStatus={onOpenStatus}
          onMobileViewChange={onMobileViewChange}
          onBeforeLeave={done}
          onDismiss={onDone}
        />

        <button onClick={done} className="auth-submit-btn w-full py-3.5 mt-4 rounded-2xl text-white font-bold text-[15px] flex items-center justify-center gap-2 min-h-[44px]">
          <Check className="w-4 h-4" /> Start chatting
        </button>
        <button onClick={done} className="w-full mt-1 py-2 text-xs text-muted-foreground hover:underline min-h-[44px]">
          Skip for now
        </button>
      </div>
    </div>
  )
}
