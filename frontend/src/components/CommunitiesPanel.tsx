import { useEffect, useMemo, useRef, useState } from 'react'
import { handleMenuKeyDown } from '../utils/menuKeyboard'
import { swipeTabHandlers } from '../utils/motion'
import { LongPressable } from './LongPressable'
import { useProfileViewStore } from '../store/profileView'
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Flag,
  Download,
  FileArchive,
  FileSpreadsheet,
  FileText,
  ImagePlus,
  Paperclip,
  Link2,
  Megaphone,
  MoreVertical,
  Pencil,
  Pin,
  Plus,
  Search,
  Send,
  Share2,
  Shield,
  Trash2,
  Unlink,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import api, { blockApi, communityApi, uploadApi } from '../services/api'
import wsService from '../services/websocket'
import {
  buildAnnouncementEntries,
  pinnedAnnouncements,
} from '../utils/announcementChat'
import { PanelHeader, BackButton, CloseButton, DialogHeader } from './PanelHeader'
import { useAuthStore } from '../store/auth'
import { getPanelCache, setPanelCache } from '../utils/panelCache'
import { normalizeCommunityEx as normalizeEx, parseCommunityExList, type CommunityEx } from '../utils/communityEx'
import { useFocusTrap } from '../hooks/useDismiss'
import { ConfirmDialog } from './ConfirmDialog'
import { formatTime, plural } from '../utils/format'
import { prettyPreview } from '../utils/messageEffects'
import {
  COMMUNITY_CATEGORIES,
  COMMUNITY_THEMES,
  COMMUNITY_THEME_GRADIENTS,
  communityInitials,
  communityRole,
  communityStats,
  communityTheme,
  groupCommunities,
  parseTags,
  peopleLabel,
  validateCommunityForm,
  validateTags,
  type Community,
  type CommunityFilter,
} from '../utils/communities'

/**
 * Communities — Phase 9 redesign + Phase 18 discovery + Phase 21 section
 * improvement (categories/tags/rules/avatar, invite links with QR,
 * owner/admin/member roles, join approval, complete roster, mute,
 * report, announcement pin/edit/delete/reactions/media).
 *
 * Private communities never appear in Discover and are invite-only.
 * Pending join requests grant no access. Counts are real deduplicated
 * member totals; sort is newest or most members, never "trending".
 */

/* Phase 18 endpoints. Prefer communityApi methods when present; fall back
   to the shared axios instance so this panel works before api.ts grows
   discover/join/leave helpers. */
const discoverApi = (q: string, category = '', sort = 'newest') =>
  typeof (communityApi as any).discover === 'function'
    ? category || sort !== 'newest'
      ? (communityApi as any).discover(q, { category: category || undefined, sort })
      : (communityApi as any).discover(q)
    : (api as any).get('/api/communities/discover', { params: { q, category, sort } }).then((r: any) => r.data)
const joinApi = (id: number) =>
  typeof (communityApi as any).join === 'function'
    ? (communityApi as any).join(id)
    : (api as any).post(`/api/communities/${id}/join`).then((r: any) => r.data)
const leaveApi = (id: number) =>
  typeof (communityApi as any).leave === 'function'
    ? (communityApi as any).leave(id)
    : (api as any).post(`/api/communities/${id}/leave`).then((r: any) => r.data)

const roleLabel = (c: CommunityEx, userId: number | null | undefined) =>
  c.role === 'owner' || communityRole(c, userId) === 'owner'
    ? 'Owner'
    : c.role === 'admin'
      ? 'Admin'
      : c.role === 'member'
        ? 'Joined'
        : c.role === 'pending'
          ? 'Requested'
          : c.role === 'linked'
            ? 'In via group'
            : null

const canManage = (c: CommunityEx, userId: number | null | undefined) =>
  c.role === 'owner' || c.role === 'admin' || communityRole(c, userId) === 'owner'
const hasAccessRole = (c: CommunityEx, userId: number | null | undefined) =>
  communityRole(c, userId) === 'owner' ||
  c.role === 'owner' || c.role === 'admin' || c.role === 'member' || c.role === 'linked'

const REPORT_REASONS = [
  ['spam', 'Spam'], ['harassment', 'Harassment'], ['hate', 'Hate'],
  ['explicit', 'Explicit content'], ['scam', 'Scam'], ['violence', 'Violence'],
  ['other', 'Other'],
] as const
const ANNOUNCE_REACTIONS = ['❤️', '👍', '🎉', '🙏', '🔥']

/** Honest member label: backend member_count counts the owner, joined
    members and linked-group members once each. Without it (legacy rows)
    fall back to the roster-derived label, which never overclaims. */
const membersLabel = (c: CommunityEx, fallback: string) =>
  c.member_count != null
    ? `${c.member_count} ${c.member_count === 1 ? 'member' : 'members'}`
    : fallback

type DetailTab = 'home' | 'groups' | 'members' | 'about'
const DETAIL_TABS: { id: DetailTab; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'groups', label: 'Groups' },
  { id: 'members', label: 'Members' },
  { id: 'about', label: 'About' },
]

interface FormState {
  mode: 'create' | 'edit'
  id?: number
  name: string
  desc: string
  isPublic: boolean
  initialIsPublic: boolean
  category: string
  tags: string
  rules: string
  avatarUrl: string | null
  coverUrl: string | null
  avatarTheme: string
  joinMode: 'open' | 'approval'
  error: string | null
  busy: boolean
}

const blankForm = (mode: 'create' | 'edit', c?: CommunityEx): FormState => ({
  mode,
  id: c?.id,
  name: c?.name || '',
  desc: c?.description || '',
  isPublic: c?.is_public ?? false,
  initialIsPublic: c?.is_public ?? false,
  category: c?.category || '',
  tags: (c?.tags || []).join(', '),
  rules: c?.rules || '',
  avatarUrl: c?.avatar_url || null,
  coverUrl: c?.cover_url || null,
  avatarTheme: c?.avatar_theme || 'violet',
  joinMode: c?.join_mode || 'open',
  error: null,
  busy: false,
})

interface ConfirmState {
  kind: 'delete' | 'unlink' | 'removeMember' | 'transfer' | 'revokeInvite' | 'deleteAnnouncement' | 'leave'
  groupId?: number
  groupTitle?: string
  userId?: number
  userName?: string
  announcementId?: number
  announcementText?: string
  error: string | null
  busy: boolean
}

interface ReportState {
  targetUserId?: number
  targetName: string
  reason: string
  details: string
  error: string | null
  busy: boolean
}

const errorText = (e: any, fallback: string) =>
  e?.response?.data?.message || e?.response?.data?.detail || fallback

/* Phase 42.1/46: shared panel cache survives unmount and is prefilled on
   idle after chat load — first open and reopening show the last
   lists/counts instantly, refetch happens silently behind them. */
type CommunitiesCache = { lists: CommunityEx[]; discover: CommunityEx[] }

export function CommunitiesPanel({
  onClose,
  conversations,
  onOpenChat,
}: {
  onClose: () => void
  conversations: any[]
  onOpenChat: (id: number) => void
}) {
  const openProfile = useProfileViewStore((s) => s.openProfile)
  const { user } = useAuthStore()
  const cached = getPanelCache<CommunitiesCache>('communities', user?.id ?? null)
  const [lists, setLists] = useState<CommunityEx[]>(() => cached?.lists ?? [])
  const [loading, setLoading] = useState(() => !cached)
  const [loadError, setLoadError] = useState(false)
  const [refreshError, setRefreshError] = useState(false)
  const [filter, setFilter] = useState<CommunityFilter | 'discover'>('all')
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<number | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('home')
  const [menuOpen, setMenuOpen] = useState(false)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [announceError, setAnnounceError] = useState<string | null>(null)
  const [threads, setThreads] = useState<Record<number, any[]>>({})
  const [threadLoading, setThreadLoading] = useState<Record<number, boolean>>({})
  const [threadError, setThreadError] = useState<Record<number, boolean>>({})
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerQuery, setPickerQuery] = useState('')
  const [pickerBusyId, setPickerBusyId] = useState<number | null>(null)
  const [pickerError, setPickerError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null)
  /* Phase 48: Block / discover Leave+Cancel-request / invite Regenerate
     go through the shared Cancel-first ConfirmDialog (the older custom
     confirm above still serves detail-view delete/leave/etc.). */
  const [sharedConfirm, setSharedConfirm] = useState<
    | { kind: 'block'; userId: number; userName: string; busy: boolean }
    | { kind: 'discoverLeave'; community: CommunityEx; busy: boolean }
    | { kind: 'regenerateInvite'; community: CommunityEx; busy: boolean }
    | null
  >(null)
  const [showAllMembers, setShowAllMembers] = useState(false)
  const [discoverLists, setDiscoverLists] = useState<CommunityEx[]>(() => cached?.discover ?? [])
  const [discoverLoading, setDiscoverLoading] = useState(false)
  const [discoverError, setDiscoverError] = useState(false)
  const [discoverLoaded, setDiscoverLoaded] = useState(() => !!cached?.discover.length)
  const [membershipBusyId, setMembershipBusyId] = useState<number | null>(null)
  const [discoverCategory, setDiscoverCategory] = useState('')
  const [discoverSort, setDiscoverSort] = useState<'newest' | 'members'>('newest')
  const [inviteEntry, setInviteEntry] = useState('')
  const [inviteEntryBusy, setInviteEntryBusy] = useState(false)
  const [roster, setRoster] = useState<Record<number, { members: any[]; pending: any[]; total: number }>>({})
  const [rosterLoading, setRosterLoading] = useState(false)
  const [rosterError, setRosterError] = useState(false)
  const [memberQuery, setMemberQuery] = useState('')
  const [memberBusyId, setMemberBusyId] = useState<number | null>(null)
  const [report, setReport] = useState<ReportState | null>(null)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [inviteExpiry, setInviteExpiry] = useState('')
  const [inviteMaxUses, setInviteMaxUses] = useState('')
  const [inviteQr, setInviteQr] = useState<{ size: number; path: string } | null>(null)
  type AnnAttach = { url: string; type: 'image' | 'file'; name: string; size: number }
  const [announceAttach, setAnnounceAttach] = useState<Record<number, AnnAttach | null>>({})
  const [editingAnn, setEditingAnn] = useState<{ id: number; text: string } | null>(null)
  const [annBusyId, setAnnBusyId] = useState<number | null>(null)
  const [uploading, setUploading] = useState<string | null>(null)
  /* Phase 22 announcement chat: per-bubble action menu, optimistic
     sending/failed bubble, pinned-banner cycling, scroll state. */
  const [annMenu, setAnnMenu] = useState<{ id: number; top: number; left: number } | null>(null)
  const [pendingAnn, setPendingAnn] = useState<{
    communityId: number; text: string
    attach: { url: string; type: 'image' | 'file'; name: string; size: number } | null
    status: 'sending' | 'failed'
  } | null>(null)
  const [showJump, setShowJump] = useState(false)
  const [hasNewBelow, setHasNewBelow] = useState(false)
  const [pinnedIdx, setPinnedIdx] = useState(0)
  const [highlightAnnId, setHighlightAnnId] = useState<number | string | null>(null)

  const loadSeq = useRef(0)
  const discoverSeq = useRef(0)
  const openerRef = useRef<number | null>(null)
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)
  const formRef = useRef<HTMLDivElement | null>(null)
  const confirmRef = useRef<HTMLDivElement | null>(null)
  const pickerRef = useRef<HTMLDivElement | null>(null)
  /* Exact layer openers. The shared focus trap cannot infer these reliably:
     autofocus inside a dialog runs before its effect records activeElement,
     and menu items unmount when they open Edit/Delete. Capture the trigger
     (or the persistent Community options button for menu actions) instead. */
  const formOpenerRef = useRef<HTMLElement | null>(null)
  const confirmOpenerRef = useRef<HTMLElement | null>(null)
  const pickerOpenerRef = useRef<HTMLElement | null>(null)
  const reportRef = useRef<HTMLDivElement | null>(null)
  const reportOpenerRef = useRef<HTMLElement | null>(null)
  const announceRefs = useRef<Record<number, HTMLTextAreaElement | null>>({})
  const annMenuOpenerRef = useRef<HTMLElement | null>(null)
  const annMenuRef = useRef<HTMLDivElement | null>(null)
  const threadRef = useRef<HTMLDivElement | null>(null)
  const nearBottomRef = useRef(true)
  const scrolledForRef = useRef<number | null>(null)
  const threadLenRef = useRef(0)
  const openIdRef = useRef<number | null>(null)
  const linkedGroupIdsRef = useRef<Set<number>>(new Set())
  const userIdRef = useRef<number | null | undefined>(null)
  openIdRef.current = openId
  userIdRef.current = user?.id

  useFocusTrap(formRef, !!form)
  useFocusTrap(confirmRef, !!confirmState)
  useFocusTrap(pickerRef, pickerOpen)
  useFocusTrap(reportRef, !!report)

  const restoreFocus = (opener: HTMLElement | null) => {
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    })
  }
  const openForm = (next: FormState, opener: HTMLElement | null) => {
    formOpenerRef.current = opener
    setForm(next)
  }
  const closeForm = () => {
    setForm(null)
    restoreFocus(formOpenerRef.current)
  }
  const openConfirm = (next: ConfirmState, opener: HTMLElement | null) => {
    confirmOpenerRef.current = opener
    setConfirmState(next)
  }
  const closeConfirm = () => {
    setConfirmState(null)
    restoreFocus(confirmOpenerRef.current)
  }
  const openPicker = (opener: HTMLElement | null) => {
    pickerOpenerRef.current = opener
    setPickerQuery('')
    setPickerError(null)
    setPickerOpen(true)
  }
  const closePicker = () => {
    setPickerOpen(false)
    restoreFocus(pickerOpenerRef.current)
  }

  const load = () => {
    const seq = ++loadSeq.current
    if (!getPanelCache('communities', user?.id ?? null)) setLoading(true)
    communityApi
      .list()
      .then((r: any) => {
        if (seq !== loadSeq.current) return
        // Phase 52: malformed success payload is an error, never a
        // fake "No communities yet" that poisons the cache.
        const rows = r?.success ? parseCommunityExList(r.data) : null
        if (rows) {
          setPanelCache<CommunitiesCache>('communities', user?.id ?? null, {
            lists: rows,
            discover: getPanelCache<CommunitiesCache>('communities', user?.id ?? null)?.discover ?? [],
          })
          setLists(rows)
          setLoadError(false)
          setRefreshError(false)
        } else if (lists.length > 0) setRefreshError(true)
        else setLoadError(true)
      })
      .catch(() => {
        if (seq !== loadSeq.current) return
        if (lists.length > 0) setRefreshError(true)
        else setLoadError(true)
      })
      .finally(() => {
        if (seq === loadSeq.current) setLoading(false)
      })
  }
  useEffect(load, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (getPanelCache('communities', user?.id ?? null))
      setPanelCache<CommunitiesCache>('communities', user?.id ?? null, { lists, discover: discoverLists })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lists, discoverLists])

  const loadDiscover = (q: string, category = discoverCategory, sort = discoverSort) => {
    const seq = ++discoverSeq.current
    setDiscoverLoading(true)
    discoverApi(q.trim(), category, sort)
      .then((r: any) => {
        if (seq !== discoverSeq.current) return
        const rows = r?.success ? parseCommunityExList(r.data) : null
        if (rows) {
          const prevCache = getPanelCache<CommunitiesCache>('communities', user?.id ?? null)
          if (prevCache) setPanelCache<CommunitiesCache>('communities', user?.id ?? null, { ...prevCache, discover: rows })
          setDiscoverLists(rows)
          setDiscoverError(false)
          setDiscoverLoaded(true)
        } else setDiscoverError(true)
      })
      .catch(() => {
        if (seq === discoverSeq.current) setDiscoverError(true)
      })
      .finally(() => {
        if (seq === discoverSeq.current) setDiscoverLoading(false)
      })
  }

  /* Discover search is server-side (public name/description), debounced;
     the same search box filters your own list client-side elsewhere. */
  useEffect(() => {
    if (filter !== 'discover') return
    const t = setTimeout(
      () => loadDiscover(query, discoverCategory, discoverSort),
      discoverLoaded ? 300 : 0,
    )
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, query, discoverCategory, discoverSort])

  const applyMembership = (saved: CommunityEx) => {
    setDiscoverLists((l) => l.map((x) => (x.id === saved.id ? saved : x)))
    setLists((l) => {
      if (saved.role == null) return l.filter((x) => x.id !== saved.id)
      return l.some((x) => x.id === saved.id)
        ? l.map((x) => (x.id === saved.id ? saved : x))
        : [saved, ...l]
    })
  }

  const joinCommunity = async (c: CommunityEx) => {
    if (membershipBusyId != null) return
    setMembershipBusyId(c.id)
    try {
      const r = await joinApi(c.id)
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
      applyMembership(saved)
      setNotice({
        kind: 'status',
        text: saved.role === 'pending'
          ? `Request sent to “${saved.name}”. You’ll get access when the owner or an admin approves.`
          : `Joined “${saved.name}”. Its announcements are open to you now.`,
      })
      if (openId === saved.id && saved.role !== 'pending') loadThread(saved.id)
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not join this community.') })
    } finally {
      setMembershipBusyId(null)
    }
  }

  const leaveCommunity = async (c: CommunityEx) => {
    if (membershipBusyId != null) return
    setMembershipBusyId(c.id)
    try {
      const r = await leaveApi(c.id)
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
      const wasPending = c.role === 'pending'
      applyMembership(saved)
      if (saved.role == null) {
        setThreads((t) => ({ ...t, [saved.id]: [] }))
        setNotice({
          kind: 'status',
          text: wasPending
            ? `Join request to “${saved.name}” cancelled.`
            : `Left “${saved.name}”. You can rejoin from Discover while it stays public.`,
        })
      } else {
        setNotice({ kind: 'status', text: `Left “${saved.name}”, but you still see it through a linked group.` })
      }
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not leave this community.') })
    } finally {
      setMembershipBusyId(null)
    }
  }


  const applySaved = (saved: CommunityEx) => {
    setLists((l) =>
      l.some((x) => x.id === saved.id)
        ? l.map((x) => (x.id === saved.id ? saved : x))
        : [saved, ...l],
    )
    setDiscoverLists((l) =>
      saved.is_public
        ? l.map((x) => (x.id === saved.id ? saved : x))
        : l.filter((x) => x.id !== saved.id),
    )
  }

  const loadRoster = (id: number, q = '') => {
    if (typeof (communityApi as any).members !== 'function') return
    setRosterLoading(true)
    setRosterError(false)
    ;(communityApi as any)
      .members(id, q)
      .then((r: any) => {
        // Phase 52: members/pending must both be real arrays; a
        // malformed payload is an error and the previous roster
        // (members + join requests) stays on screen.
        const validRow = (m: any) => m && typeof m === 'object' && m.user_id != null
        if (
          r?.success && r.data && typeof r.data === 'object' &&
          Array.isArray(r.data.members) && Array.isArray(r.data.pending)
        ) {
          const members = r.data.members.filter(validRow)
          setRoster((prev) => ({
            ...prev,
            [id]: {
              members,
              pending: r.data.pending.filter(validRow),
              total: typeof r.data.total === 'number' && Number.isFinite(r.data.total)
                ? r.data.total
                : members.length,
            },
          }))
          setRosterError(false)
        } else setRosterError(true)
      })
      .catch(() => setRosterError(true))
      .finally(() => setRosterLoading(false))
  }

  const joinWithInvite = async () => {
    const raw = inviteEntry.trim()
    if (!raw || inviteEntryBusy) return
    /* Accept a full invite link or a bare code. */
    const code = raw.includes('/community-invite/')
      ? decodeURIComponent(raw.split('/community-invite/')[1].split(/[/?#]/)[0])
      : raw.includes('/invite/')
        ? decodeURIComponent(raw.split('/invite/')[1].split(/[/?#]/)[0])
        : raw
    setInviteEntryBusy(true)
    try {
      const r = await (communityApi as any).joinInvite(code)
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
      applySaved(saved)
      setInviteEntry('')
      setNotice({ kind: 'status', text: `Joined “${saved.name}” with your invite.` })
      openerRef.current = saved.id
      setOpenId(saved.id)
      setDetailTab('home')
      loadThread(saved.id)
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'That invite code did not work.') })
    } finally {
      setInviteEntryBusy(false)
    }
  }

  const toggleMute = async (c: CommunityEx) => {
    try {
      const r = await (communityApi as any).mute(c.id, !c.muted)
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
      applySaved(saved)
      setNotice({
        kind: 'status',
        text: saved.muted
          ? `Muted “${saved.name}”. Announcement notifications are off on all your devices.`
          : `Unmuted “${saved.name}”.`,
      })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not change mute.') })
    }
  }

  const openReport = (next: ReportState, opener: HTMLElement | null) => {
    reportOpenerRef.current = opener
    setReport(next)
  }
  const closeReport = () => {
    setReport(null)
    restoreFocus(reportOpenerRef.current)
  }
  const submitReport = async () => {
    if (!report || report.busy || !openData) return
    setReport({ ...report, busy: true, error: null })
    try {
      const r = await (communityApi as any).report(openData.id, {
        reason: report.reason,
        details: report.details.trim() || undefined,
        ...(report.targetUserId ? { target_user_id: report.targetUserId } : {}),
      })
      if (!r?.success) throw new Error(r?.message || 'Failed')
      setReport(null)
      restoreFocus(reportOpenerRef.current)
      setNotice({ kind: 'status', text: 'Report submitted. Our team will review it.' })
    } catch (e: any) {
      setReport({ ...report, busy: false, error: errorText(e, 'Could not submit the report.') })
    }
  }

  const memberAction = async (
    c: CommunityEx,
    userId: number,
    run: () => Promise<any>,
    doneText: string,
  ) => {
    if (memberBusyId != null) return
    setMemberBusyId(userId)
    try {
      const r = await run()
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
      applySaved(saved)
      loadRoster(c.id, memberQuery)
      setNotice({ kind: 'status', text: doneText })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'That did not work.') })
    } finally {
      setMemberBusyId(null)
    }
  }

  const applyInviteState = (id: number, state: {
    invite_code: string | null
    invite_expires_at: string | null
    invite_max_uses: number | null
    invite_uses: number | null
  }) => {
    const merge = (l: CommunityEx[]) => l.map((x) => (x.id === id ? { ...x, ...state } : x))
    setLists(merge)
    setDiscoverLists(merge)
  }

  const manageInvite = async (c: CommunityEx, mode: 'create' | 'revoke') => {
    if (inviteBusy) return
    setInviteBusy(true)
    try {
      const r = mode === 'create'
        ? await (communityApi as any).createInvite(c.id, {
            expires_days: inviteExpiry ? Number(inviteExpiry) : null,
            max_uses: inviteMaxUses ? Number(inviteMaxUses) : null,
          })
        : await (communityApi as any).revokeInvite(c.id)
      /* Phase 52: the invite endpoints return the new invite state
         ({code, expires_at, max_uses, uses}) — that is server truth.
         Never depend on a follow-up detail fetch: if it failed, the
         old, now-dead link stayed on screen as ready to copy/share. */
      const state = r?.data
      const valid = r?.success === true && state && typeof state === 'object' &&
        (mode === 'create'
          ? typeof state.code === 'string' && state.code.length > 0
          : state.code === null)
      if (!valid) {
        /* The server may already have regenerated/revoked, so the
           link on screen cannot be trusted. Hide it (fail closed)
           and say plainly that it was not confirmed. */
        applyInviteState(c.id, {
          invite_code: null, invite_expires_at: null,
          invite_max_uses: null, invite_uses: null,
        })
        setNotice({
          kind: 'alert',
          text: mode === 'create'
            ? 'The invite link may have changed, but the new link could not be loaded. The old link is hidden — create a new link to share.'
            : 'Could not confirm the invite link was revoked. The link is hidden here — try revoking again before sharing anything.',
        })
        return
      }
      applyInviteState(c.id, {
        invite_code: state.code,
        invite_expires_at: typeof state.expires_at === 'string' ? state.expires_at : null,
        invite_max_uses: typeof state.max_uses === 'number' ? state.max_uses : null,
        invite_uses: typeof state.uses === 'number' ? state.uses : null,
      })
      setNotice({
        kind: 'status',
        text: mode === 'create'
          ? 'New invite link ready. The old link no longer works.'
          : 'Invite link revoked. Nobody can join with it now.',
      })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not update the invite link.') })
    } finally {
      setInviteBusy(false)
    }
  }

  const announcementAction = async (
    c: CommunityEx,
    annId: number,
    run: () => Promise<any>,
    doneText?: string,
  ) => {
    if (annBusyId != null) return
    setAnnBusyId(annId)
    try {
      const r = await run()
      if (!r?.success) throw new Error(r?.message || 'Failed')
      loadThread(c.id, true)
      if (doneText) setNotice({ kind: 'status', text: doneText })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'That did not work.') })
    } finally {
      setAnnBusyId(null)
    }
  }

  const uploadImage = async (
    file: File,
    apply: (url: string) => void,
    label: string,
  ) => {
    setUploading(label)
    try {
      const r: any = await uploadApi.upload(file)
      const url = r?.data?.cloudinary_url || r?.data?.url
      if (!url) throw new Error('Upload unavailable')
      apply(url)
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Upload failed. Try again.') })
    } finally {
      setUploading(null)
    }
  }

  /* Phase 22.1 document attach: the upload endpoint genuinely accepts
     pdf/txt/csv/doc/docx/xls/xlsx/zip (15MB) and announce accepts
     media_type 'file', so documents are real, not a fake attach. */
  const uploadAnnouncementAttach = async (file: File, c: CommunityEx) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase()
    const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'webp']
    const docExts = ['pdf', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'zip']
    if (![...imageExts, ...docExts].includes(ext)) {
      setNotice({ kind: 'alert', text: 'Attach an image or a document (PDF, Word, Excel, CSV, text or ZIP).' })
      return
    }
    if (file.size > 15 * 1024 * 1024) {
      setNotice({ kind: 'alert', text: 'Attachment too large. Max 15MB.' })
      return
    }
    setUploading('announce')
    try {
      const r: any = await uploadApi.upload(file)
      const url = r?.data?.cloudinary_url || r?.data?.url
      if (!url) throw new Error('Upload unavailable')
      setAnnounceAttach((m) => ({
        ...m,
        [c.id]: {
          url,
          type: imageExts.includes(ext) ? 'image' : 'file',
          name: file.name,
          size: file.size,
        },
      }))
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Upload failed. Try again.') })
    } finally {
      setUploading(null)
    }
  }

  const convById = useMemo(() => {
    const m = new Map<number, any>()
    for (const c of conversations || []) if (c?.id != null) m.set(c.id, c)
    return m
  }, [conversations])

  const openData = lists.find((c) => c.id === openId) || discoverLists.find((c) => c.id === openId) || null
  const inviteLink = openData?.invite_code
    ? `${window.location.origin}/community-invite/${openData.invite_code}`
    : null
  /* Invite QR is generated locally with uqr; the link never leaves the
     device to render the code. */
  useEffect(() => {
    let cancelled = false
    setInviteQr(null)
    if (!inviteLink) return
    import('uqr')
      .then(({ encode }) => {
        if (cancelled) return
        const result = encode(inviteLink, { ecc: 'M', border: 4 })
        let path = ''
        result.data.forEach((row, y) => {
          row.forEach((dark, x) => {
            if (dark) path += `M${x} ${y}h1v1h-1z`
          })
        })
        if (path) setInviteQr({ size: result.size, path })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [inviteLink])
  const sections = useMemo(
    () => groupCommunities(lists, user?.id, query, filter === 'discover' ? 'all' : filter, convById),
    [lists, user?.id, query, filter, convById],
  )
  const ownedCount = lists.filter((c) => communityRole(c, user?.id) === 'owner').length
  const joinedCount = lists.length - ownedCount
  const myGroups = (conversations || []).filter((c: any) => c?.is_group)

  const closeDetail = () => {
    const opener = openerRef.current
    setOpenId(null)
    setMenuOpen(false)
    setPickerOpen(false)
    setShowAllMembers(false)
    requestAnimationFrame(() => {
      if (opener != null) {
        document
          .querySelector<HTMLElement>(`[data-community-open="${opener}"]`)
          ?.focus({ preventScroll: true })
      }
    })
  }

  /* Escape closes only the topmost layer, then detail, never the panel. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      /* Shared ConfirmDialog's capture handler closes only itself;
         never let this panel handler also close the detail view. */
      if (sharedConfirm) return
      if (report) {
        if (report.busy) return
        e.preventDefault(); e.stopPropagation(); closeReport()
      } else if (confirmState) {
        if (confirmState.busy) return
        e.preventDefault(); e.stopPropagation(); closeConfirm()
      } else if (form) {
        if (form.busy) return
        e.preventDefault(); e.stopPropagation(); closeForm()
      } else if (pickerOpen) {
        if (pickerBusyId != null) return
        e.preventDefault(); e.stopPropagation(); closePicker()
      } else if (annMenu) {
        e.preventDefault(); e.stopPropagation(); closeAnnMenu()
      } else if (menuOpen) {
        e.preventDefault(); e.stopPropagation(); setMenuOpen(false)
        menuBtnRef.current?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
      } else if (openId != null) {
        e.preventDefault(); e.stopPropagation(); closeDetail()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  const loadThread = (id: number, silent = false) => {
    if (!silent) {
      setThreadLoading((t) => ({ ...t, [id]: true }))
      setThreadError((t) => ({ ...t, [id]: false }))
    }
    communityApi
      .announcements(id)
      .then((r: any) => {
        // Phase 52: malformed success payload is an error, never a
        // fake "No announcements yet"; shown announcements stay.
        if (r?.success && Array.isArray(r.data)) {
          const rows = r.data.filter((a: any) => a && typeof a === 'object')
          setThreads((t) => ({ ...t, [id]: rows }))
          setThreadError((t) => ({ ...t, [id]: false }))
        } else if (r?.success || !silent) {
          setThreadError((t) => ({ ...t, [id]: true }))
        }
      })
      .catch(() => { if (!silent) setThreadError((t) => ({ ...t, [id]: true })) })
      .finally(() => setThreadLoading((t) => ({ ...t, [id]: false })))
  }
  const loadThreadRef = useRef(loadThread)
  loadThreadRef.current = loadThread

  const openCommunity = (c: CommunityEx) => {
    openerRef.current = c.id
    setOpenId(c.id)
    setDetailTab('home')
    setMenuOpen(false)
    setPickerOpen(false)
    setShowAllMembers(false)
    setAnnounceError(null)
    /* Public non-members and pending requests preview metadata only;
       announcements are gated by the backend, so don't fetch yet. */
    setMemberQuery('')
    setEditingAnn(null)
    if (hasAccessRole(c, user?.id)) loadThread(c.id)
  }

  /* ── Phase 22 announcement chat ─────────────────────────────── */
  const closeAnnMenu = () => {
    setAnnMenu(null)
    restoreFocus(annMenuOpenerRef.current)
  }
  const openAnnMenu = (annId: number, trigger: HTMLElement | null) => {
    annMenuOpenerRef.current = trigger
    const rect = trigger?.getBoundingClientRect()
    const width = 264
    const left = rect
      ? Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))
      : 8
    const top = rect
      ? rect.bottom + 190 > window.innerHeight
        ? Math.max(8, rect.top - 196)
        : rect.bottom + 6
      : 80
    setAnnMenu({ id: annId, top, left })
  }
  useEffect(() => {
    if (annMenu) annMenuRef.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true })
  }, [annMenu?.id])

  /* Phase 22.2 scroll model: on phone/touch the announcements
     stream flows at natural height and the community page scrolls
     as one — no nested scroll trap under the finger. On desktop
     the capped stream scrolls internally and chains to the page
     at its edges. Which model is active is read from the computed
     overflow, so JS and CSS can never disagree. */
  const threadScrollable = (el: HTMLDivElement) => {
    const oy = window.getComputedStyle?.(el).overflowY
    return (oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 4
  }
  const updateThreadScrollState = () => {
    const el = threadRef.current
    if (!el) return
    let distance: number
    if (threadScrollable(el)) {
      distance = el.scrollHeight - el.scrollTop - el.clientHeight
    } else {
      const rect = el.getBoundingClientRect()
      distance = rect.bottom - window.innerHeight
      // Jump button only once the announcements area has entered
      // the viewport; before that there is nothing to jump from.
      if (rect.top >= window.innerHeight) { setShowJump(false); return }
    }
    nearBottomRef.current = distance < 160
    setShowJump(distance > 320)
    if (distance < 160) setHasNewBelow(false)
  }
  const scrollThreadToBottom = (smooth = true, initial = false) => {
    const el = threadRef.current
    if (!el) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    requestAnimationFrame(() => {
      if (threadScrollable(el)) {
        if (typeof el.scrollTo === 'function') {
          el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced ? 'smooth' : 'auto' })
        } else {
          el.scrollTop = el.scrollHeight
        }
      } else if (initial) {
        // Flow model: opening a community must not yank the whole
        // page past the hero/tabs to the latest announcement. Just
        // record where the reader is; the jump button offers it.
        updateThreadScrollState()
        return
      } else {
        // Flow model: bring the end of the announcements area
        // (composer / member bar, after the stream) into view.
        const area = el.closest('.communities-annchat')
        const target = (area?.lastElementChild as HTMLElement | null) || el
        target.scrollIntoView?.({ block: 'end', behavior: smooth && !reduced ? 'smooth' : 'auto' })
      }
      nearBottomRef.current = true
      setShowJump(false)
      setHasNewBelow(false)
    })
  }
  const onThreadScroll = updateThreadScrollState
  /* In the flow model the page (.communities-scroll) scrolls, not
     the thread, so near-bottom / jump state follows page scrolls
     too. Capture phase catches the inner page scroller. */
  useEffect(() => {
    const onPageScroll = () => { if (openIdRef.current != null) updateThreadScrollState() }
    document.addEventListener('scroll', onPageScroll, { capture: true, passive: true })
    return () => document.removeEventListener('scroll', onPageScroll, { capture: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* Auto-scroll: land at the latest on open; follow new messages only
     when already near the bottom (or sending), else offer the jump
     button with a new-message dot instead of yanking the reader. */
  const openThreadLen = openId != null ? (threads[openId]?.length ?? 0) : 0
  useEffect(() => {
    if (openId == null) return
    if (scrolledForRef.current !== openId) {
      if (openThreadLen > 0 || pendingAnn?.communityId === openId) {
        scrolledForRef.current = openId
        threadLenRef.current = openThreadLen
        scrollThreadToBottom(false, true)
      }
      return
    }
    if (openThreadLen > threadLenRef.current) {
      if (nearBottomRef.current) scrollThreadToBottom(true)
      else { setShowJump(true); setHasNewBelow(true) }
    }
    threadLenRef.current = openThreadLen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, openThreadLen, pendingAnn?.status])
  useEffect(() => {
    if (openId == null) { scrolledForRef.current = null; setAnnMenu(null) }
  }, [openId])

  /* Live stream: the backend emits community.announcement to
     everyone with community access (announcements are never
     forwarded to linked groups). A manual 📢 message in a linked
     group still refreshes the legacy entries. No fake typing or
     presence, just the real new announcement. */
  useEffect(() => {
    const onCommunityAnnouncement = (payload: any) => {
      const id = openIdRef.current
      if (id != null && payload?.community_id === id) loadThreadRef.current(id, true)
    }
    const onMessageNew = (payload: any) => {
      const id = openIdRef.current
      if (id == null || payload?.sender_id === userIdRef.current) return
      if (
        linkedGroupIdsRef.current.has(payload?.conversation_id) &&
        typeof payload?.content === 'string' &&
        payload.content.startsWith('📢 ')
      ) {
        loadThreadRef.current(id, true)
      }
    }
    wsService.on('community.announcement', onCommunityAnnouncement)
    wsService.on('message.new', onMessageNew)
    return () => {
      wsService.off('community.announcement', onCommunityAnnouncement)
      wsService.off('message.new', onMessageNew)
    }
  }, [])

  const jumpToAnnouncement = (annId: number | string) => {
    const el = threadRef.current?.querySelector<HTMLElement>(`[data-announcement="${annId}"]`)
    if (!el) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
    }
    setHighlightAnnId(annId)
    window.setTimeout(() => setHighlightAnnId((h) => (h === annId ? null : h)), 1800)
  }


  const submitForm = async () => {
    if (!form || form.busy) return
    const tags = parseTags(form.tags)
    const invalid =
      validateCommunityForm(form.name, form.desc) ||
      validateTags(tags) ||
      (form.rules.trim().length > 2000 ? 'Rules must be 2000 characters or fewer.' : null)
    if (invalid) {
      setForm({ ...form, error: invalid })
      return
    }
    setForm({ ...form, busy: true, error: null })
    try {
      /* Only send is_public when it actually changes (create: when
         public), so a plain rename never touches visibility. */
      const visibilityChanged = form.isPublic !== form.initialIsPublic
      const profile = {
        category: form.category || null,
        tags,
        rules: form.rules.trim() || null,
        avatar_url: form.avatarUrl,
        cover_url: form.coverUrl,
        avatar_theme: form.avatarTheme,
        join_mode: form.joinMode,
      }
      const payload = {
        name: form.name.trim(),
        description: form.desc.trim() || undefined,
        ...profile,
        ...(visibilityChanged ? { is_public: form.isPublic } : {}),
      }
      const r = form.mode === 'create'
        ? await (communityApi as any).create(payload)
        : await (communityApi as any).update(form.id!, {
            name: payload.name,
            description: form.desc.trim() || null,
            ...profile,
            ...(visibilityChanged ? { is_public: form.isPublic } : {}),
          })
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) {
        setForm({ ...form, busy: false, error: r?.message || 'Could not save this community.' })
        return
      }
      /* Phase 52 privacy: success only after the server confirms the
         exact visibility asked for. If it still reports the old
         visibility, keep the form open with an honest error instead
         of saying "Community updated." while it stays public. */
      if (visibilityChanged && saved.is_public !== form.isPublic) {
        setForm({
          ...form,
          busy: false,
          error: form.isPublic
            ? 'This community is still private — visibility did not change. Try saving again.'
            : 'This community is still public and discoverable — visibility did not change. Try saving again.',
        })
        return
      }
      setLists((l) =>
        form.mode === 'create'
          ? [saved, ...l.filter((x) => x.id !== saved.id)]
          : l.map((x) => (x.id === saved.id ? saved : x)),
      )
      setDiscoverLists((l) =>
        saved.is_public
          ? l.some((x) => x.id === saved.id)
            ? l.map((x) => (x.id === saved.id ? saved : x))
            : l
          : l.filter((x) => x.id !== saved.id),
      )
      setForm(null)
      if (form.mode === 'create') {
        setNotice({ kind: 'status', text: 'Community created. Add one of your groups to bring it alive.' })
        openerRef.current = saved.id
        setOpenId(saved.id)
        setDetailTab('groups')
        loadThread(saved.id)
        requestAnimationFrame(() => {
          document.querySelector<HTMLElement>('[aria-label="Back to communities"]')?.focus({ preventScroll: true })
        })
      } else {
        setNotice({ kind: 'status', text: 'Community updated.' })
        restoreFocus(formOpenerRef.current)
      }
    } catch (e: any) {
      setForm({ ...form, busy: false, error: errorText(e, 'Could not save this community.') })
    }
  }

  const runConfirm = async () => {
    if (!confirmState || confirmState.busy || !openData) return
    setConfirmState({ ...confirmState, busy: true, error: null })
    try {
      if (confirmState.kind === 'delete') {
        const r = await communityApi.remove(openData.id)
        // Phase 52: null/malformed response is not a deletion.
        if (r?.success !== true) throw new Error(r?.message || 'Failed')
        setLists((l) => l.filter((x) => x.id !== openData.id))
        setConfirmState(null)
        setNotice({ kind: 'status', text: `Deleted “${openData.name}”. Its groups were not changed.` })
        closeDetail()
        requestAnimationFrame(() => {
          document.querySelector<HTMLElement>('.communities-create-btn')?.focus({ preventScroll: true })
        })
      } else if (confirmState.kind === 'removeMember') {
        const r = await (communityApi as any).removeMember(openData.id, confirmState.userId!)
        const saved = normalizeEx(r?.data)
        if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
        applySaved(saved)
        loadRoster(openData.id, memberQuery)
        setConfirmState(null)
        setNotice({ kind: 'status', text: `Removed ${confirmState.userName || 'member'} from “${openData.name}”.` })
        restoreFocus(confirmOpenerRef.current)
      } else if (confirmState.kind === 'transfer') {
        const r = await (communityApi as any).transfer(openData.id, confirmState.userId!)
        const saved = normalizeEx(r?.data)
        if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
        applySaved(saved)
        loadRoster(openData.id, memberQuery)
        setConfirmState(null)
        setNotice({ kind: 'status', text: `Ownership transferred to ${confirmState.userName || 'the new owner'}. You are now an admin.` })
        restoreFocus(confirmOpenerRef.current)
      } else if (confirmState.kind === 'revokeInvite') {
        setConfirmState(null)
        await manageInvite(openData, 'revoke')
        restoreFocus(confirmOpenerRef.current)
      } else if (confirmState.kind === 'deleteAnnouncement') {
        const r = await (communityApi as any).deleteAnnouncement(openData.id, confirmState.announcementId!)
        if (!r?.success) throw new Error(r?.message || 'Failed')
        setConfirmState(null)
        loadThread(openData.id, true)
        setNotice({ kind: 'status', text: 'Announcement deleted.' })
        restoreFocus(confirmOpenerRef.current)
      } else if (confirmState.kind === 'leave') {
        setConfirmState(null)
        await leaveCommunity(openData)
        restoreFocus(confirmOpenerRef.current)
      } else {
        const r = await communityApi.removeGroup(openData.id, confirmState.groupId!)
        const saved = normalizeEx(r?.data)
        if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
        setLists((l) => l.map((x) => (x.id === saved.id ? saved : x)))
        setConfirmState(null)
        setNotice({ kind: 'status', text: `Unlinked “${confirmState.groupTitle || 'Group'}”. The group itself was not changed.` })
        restoreFocus(confirmOpenerRef.current)
      }
    } catch (e: any) {
      setConfirmState({
        ...confirmState,
        busy: false,
        error: errorText(e, confirmState.kind === 'delete' ? 'Could not delete this community.' : confirmState.kind === 'unlink' ? 'Could not unlink this group.' : 'That did not work.'),
      })
    }
  }

  const addGroup = async (convId: number) => {
    if (!openData || pickerBusyId != null) return
    setPickerBusyId(convId)
    setPickerError(null)
    try {
      const r = await communityApi.addGroup(openData.id, convId)
      const saved = normalizeEx(r?.data)
      if (!r?.success || !saved) throw new Error(r?.message || 'Failed')
      setLists((l) => l.map((x) => (x.id === saved.id ? saved : x)))
      setPickerOpen(false)
      setNotice({ kind: 'status', text: 'Group linked to this community.' })
      restoreFocus(pickerOpenerRef.current)
    } catch (e: any) {
      setPickerError(errorText(e, 'Could not link this group.'))
    } finally {
      setPickerBusyId(null)
    }
  }

  const sendAnnouncement = async (c: CommunityEx, content: string, attach: AnnAttach | null) => {
    if (sendingId != null) return
    setSendingId(c.id)
    setAnnounceError(null)
    setPendingAnn({ communityId: c.id, text: content, attach, status: 'sending' })
    nearBottomRef.current = true
    try {
      const r = attach
        ? await (communityApi as any).announce(c.id, content, {
            media_url: attach.url, media_type: attach.type,
            media_name: attach.name, media_size: attach.size,
          })
        : await communityApi.announce(c.id, content)
      if (!r?.success) throw new Error(r?.message || 'Failed')
      const notified = typeof r.data?.notified_members === 'number' ? r.data.notified_members : 0
      setPendingAnn(null)
      setNotice({
        kind: 'status',
        text: notified > 0
          ? `Announcement posted here and ${plural(notified, 'member')} notified.`
          : 'Announcement posted here. Invite members so it reaches people.',
      })
      loadThread(c.id, true)
    } catch (e: any) {
      /* Keep the bubble in the stream as failed with retry/discard —
         the text is never silently lost. */
      setPendingAnn({ communityId: c.id, text: content, attach, status: 'failed' })
      setAnnounceError(errorText(e, 'Could not send the announcement.'))
    } finally {
      setSendingId(null)
    }
  }

  const announce = (c: CommunityEx) => {
    const content = (drafts[c.id] || '').trim()
    if (!content || sendingId != null) return
    const attach = announceAttach[c.id] || null
    setDrafts((d) => ({ ...d, [c.id]: '' }))
    setAnnounceAttach((m) => ({ ...m, [c.id]: null }))
    requestAnimationFrame(() => {
      const ta = announceRefs.current[c.id]
      if (ta) ta.style.height = 'auto'
    })
    void sendAnnouncement(c, content, attach)
  }

  const fmtDay = (iso?: string | null) => {
    if (!iso) return ''
    const d = new Date(/z$/i.test(iso) || /[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`)
    if (Number.isNaN(d.getTime())) return ''
    const now = new Date()
    if (d.toDateString() === now.toDateString()) return formatTime(iso) || 'Today'
    const y = new Date(now)
    y.setDate(now.getDate() - 1)
    if (d.toDateString() === y.toDateString()) return 'Yesterday'
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  }

  const avatar = (name: string, url?: string | null, size = 'md', vtName?: string) => (
    <span className={`communities-avatar communities-avatar-${size}`} aria-hidden="true" style={vtName ? ({ viewTransitionName: vtName } as React.CSSProperties) : undefined}>
      {url ? <img src={url} alt="" loading="lazy" /> : (name || '?').trim().charAt(0).toUpperCase() || '?'}
    </span>
  )

  /* Phase 22.1 file attachment card (WhatsApp-style, Kronizen tokens):
     type icon, filename, size/type line, download. Size/name only
     when genuinely known — never invented. */
  const formatBytes = (n?: number | null) => {
    if (n == null || !Number.isFinite(n)) return ''
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${Math.round(n / 102.4) / 10} KB`
    return `${Math.round(n / 104857.6) / 10} MB`
  }
  const annFileCard = (url: string, name?: string | null, size?: number | null) => {
    const fallback = (() => {
      try { return decodeURIComponent(new URL(url, window.location.origin).pathname.split('/').pop() || '') }
      catch { return '' }
    })()
    const label = name || fallback || 'Attachment'
    const ext = (label.split('.').pop() || '').toUpperCase()
    const Icon = ['XLS', 'XLSX', 'CSV'].includes(ext)
      ? FileSpreadsheet
      : ext === 'ZIP' ? FileArchive : FileText
    const sub = [formatBytes(size), ext && ext !== label.toUpperCase() ? ext : 'File']
      .filter(Boolean).join(' · ')
    return (
      <a
        className="communities-ann-file"
        href={url}
        download={label}
        target="_blank"
        rel="noreferrer"
        aria-label={`Download ${label}`}
      >
        <span className="communities-ann-file-icon" aria-hidden="true"><Icon className="w-5 h-5" /></span>
        <span className="communities-ann-file-text">
          <strong>{label}</strong>
          <span>{sub}</span>
        </span>
        <Download className="w-5 h-5 communities-ann-file-dl" aria-hidden="true" />
      </a>
    )
  }

  /* Community avatar: uploaded photo, else generated gradient + initials. */
  const communityAvatar = (c: CommunityEx, size = 'md', vtName?: string) => {
    const [from, to] = COMMUNITY_THEME_GRADIENTS[communityTheme(c)]
    return (
      <span
        className={`communities-avatar communities-avatar-${size}`}
        aria-hidden="true"
        style={{
          background: c.avatar_url ? undefined : `linear-gradient(135deg, ${from}, ${to})`,
          color: c.avatar_url ? undefined : '#fff',
          ...(vtName ? ({ viewTransitionName: vtName } as React.CSSProperties) : {}),
        }}
      >
        {c.avatar_url ? <img src={c.avatar_url} alt="" loading="lazy" /> : communityInitials(c.name)}
      </span>
    )
  }

  const tagPills = (c: CommunityEx) => (
    <>
      {c.category && <span className="communities-pill communities-pill-quiet">{c.category}</span>}
      {c.tags.slice(0, 3).map((t) => (
        <span key={t} className="communities-pill communities-pill-tag">#{t}</span>
      ))}
    </>
  )

  const memberCluster = (members: any[]) => (
    <span className="communities-cluster" aria-hidden="true">
      {members.slice(0, 4).map((m: any) => (
        <span key={m.user_id} className="communities-cluster-item">
          {m.avatar_url ? <img src={m.avatar_url} alt="" loading="lazy" /> : (m.display_name || m.username || '?').charAt(0).toUpperCase()}
        </span>
      ))}
    </span>
  )

  const noticeBar = notice && (
    <p className={`communities-notice ${notice.kind === 'alert' ? 'communities-notice-alert' : ''}`} role={notice.kind}>
      <span>{notice.text}</span>
      <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message">
        <X className="w-4 h-4" />
      </button>
    </p>
  )

  const formInvalid = form
    ? validateCommunityForm(form.name, form.desc) ||
      validateTags(parseTags(form.tags)) ||
      (form.rules.trim().length > 2000 ? 'Rules must be 2000 characters or fewer.' : null)
    : null
  const formHint = !form || !formInvalid
    ? null
    : !form.name.trim()
      ? form.mode === 'create'
        ? 'Add a name to create your community.'
        : 'Add a name to save your changes.'
      : formInvalid
  const formDescribedBy = form?.error
    ? 'community-form-error'
    : formHint
      ? 'community-form-hint'
      : undefined

  const formDialog = form && (
    <div className="communities-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !form.busy) closeForm() }}>
      <div ref={formRef} className="communities-dialog" role="dialog" aria-modal="true" aria-labelledby="community-form-title" tabIndex={-1}>
        <DialogHeader
          titleId="community-form-title"
          title={form.mode === 'create' ? 'New community' : 'Edit community'}
          closeLabel="Close community form"
          closeDisabled={form.busy}
          onClose={closeForm}
        />
        <p className="sr-only">An umbrella over your groups, with announcements in one place.</p>
        <label className="communities-field">
          <span>Name</span>
          <input
            value={form.name}
            maxLength={100}
            autoFocus
            onChange={(e) => setForm({ ...form, name: e.target.value, error: null })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitForm() } }}
            placeholder="Community name (e.g. Apartment Block)"
            aria-invalid={!form.name.trim() || form.name.trim().length > 100}
            aria-describedby={formDescribedBy}
          />
          <small>{form.name.trim().length}/100</small>
        </label>
        <label className="communities-field">
          <span>Description <em>optional</em></span>
          <textarea
            value={form.desc}
            maxLength={500}
            rows={4}
            onChange={(e) => setForm({ ...form, desc: e.target.value, error: null })}
            placeholder="What is this community about?"
            aria-invalid={form.desc.trim().length > 500}
            aria-describedby={formDescribedBy}
          />
          <small>{form.desc.trim().length}/500</small>
        </label>

        <div className="communities-form-row">
          <label className="communities-field">
            <span>Category <em>optional</em></span>
            <select
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value, error: null })}
              aria-label="Community category"
            >
              <option value="">No category</option>
              {COMMUNITY_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
              {form.category && !COMMUNITY_CATEGORIES.includes(form.category as any) && (
                <option value={form.category}>{form.category}</option>
              )}
            </select>
          </label>
          <label className="communities-field">
            <span>Tags <em>comma separated, max 8</em></span>
            <input
              value={form.tags}
              onChange={(e) => setForm({ ...form, tags: e.target.value, error: null })}
              placeholder="exams, notes, revision"
              aria-label="Community tags"
            />
          </label>
        </div>
        <label className="communities-field">
          <span>Rules <em>optional</em></span>
          <textarea
            value={form.rules}
            maxLength={2000}
            rows={3}
            onChange={(e) => setForm({ ...form, rules: e.target.value, error: null })}
            placeholder="Be kind. No spam. One rule per line works well."
            aria-label="Community rules"
          />
          <small>{form.rules.trim().length}/2000</small>
        </label>
        <div className="communities-field">
          <span>Look</span>
          <div className="communities-look-row">
            <span
              className="communities-avatar communities-avatar-lg"
              aria-hidden="true"
              style={{
                background: form.avatarUrl
                  ? undefined
                  : `linear-gradient(135deg, ${COMMUNITY_THEME_GRADIENTS[form.avatarTheme]?.[0]}, ${COMMUNITY_THEME_GRADIENTS[form.avatarTheme]?.[1]})`,
                color: '#fff',
              }}
            >
              {form.avatarUrl ? <img src={form.avatarUrl} alt="" /> : communityInitials(form.name || 'New community')}
            </span>
            <div className="communities-theme-row" role="group" aria-label="Avatar colour theme">
              {COMMUNITY_THEMES.map((theme) => (
                <button
                  key={theme}
                  type="button"
                  aria-pressed={form.avatarTheme === theme}
                  aria-label={`${theme} theme`}
                  className={form.avatarTheme === theme ? 'communities-swatch communities-swatch-active' : 'communities-swatch'}
                  style={{ background: `linear-gradient(135deg, ${COMMUNITY_THEME_GRADIENTS[theme][0]}, ${COMMUNITY_THEME_GRADIENTS[theme][1]})` }}
                  onClick={() => setForm({ ...form, avatarTheme: theme, error: null })}
                />
              ))}
            </div>
          </div>
          <div className="communities-upload-row">
            <label className="communities-secondary-btn communities-upload-btn">
              <ImagePlus className="w-4 h-4" />
              {uploading === 'avatar' ? 'Uploading…' : form.avatarUrl ? 'Change photo' : 'Add photo'}
              <input
                type="file" accept="image/*" className="sr-only" aria-label="Upload community photo"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) uploadImage(f, (url) => setForm((cur) => cur ? { ...cur, avatarUrl: url } : cur), 'avatar')
                  e.target.value = ''
                }}
              />
            </label>
            {form.avatarUrl && (
              <button type="button" className="communities-secondary-btn" onClick={() => setForm({ ...form, avatarUrl: null })}>
                Remove photo
              </button>
            )}
            <label className="communities-secondary-btn communities-upload-btn">
              <ImagePlus className="w-4 h-4" />
              {uploading === 'cover' ? 'Uploading…' : form.coverUrl ? 'Change cover' : 'Add cover'}
              <input
                type="file" accept="image/*" className="sr-only" aria-label="Upload community cover"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) uploadImage(f, (url) => setForm((cur) => cur ? { ...cur, coverUrl: url } : cur), 'cover')
                  e.target.value = ''
                }}
              />
            </label>
            {form.coverUrl && (
              <button type="button" className="communities-secondary-btn" onClick={() => setForm({ ...form, coverUrl: null })}>
                Remove cover
              </button>
            )}
          </div>
          {form.coverUrl && <img className="communities-cover-preview" src={form.coverUrl} alt="" />}
        </div>
        <div className="communities-field">
          <span>Visibility</span>
          <div className="communities-segmented" role="group" aria-label="Community visibility">
            <button
              type="button"
              aria-pressed={!form.isPublic}
              className={!form.isPublic ? 'communities-segment communities-segment-active' : 'communities-segment'}
              onClick={() => setForm({ ...form, isPublic: false, error: null })}
            >
              Private
            </button>
            <button
              type="button"
              aria-pressed={form.isPublic}
              className={form.isPublic ? 'communities-segment communities-segment-active' : 'communities-segment'}
              onClick={() => setForm({ ...form, isPublic: true, error: null })}
            >
              Public
            </button>
          </div>
          <small>
            {form.isPublic
              ? 'Public: anyone signed in can find this community in Discover. Announcements and linked groups open only after they join.'
              : 'Private: only invited people and linked-group members can see this community. It never appears in Discover; share the invite link from About.'}
          </small>
        </div>
        {form.isPublic && (
          <div className="communities-field">
            <span>Who can join</span>
            <div className="communities-segmented" role="group" aria-label="Join mode">
              <button
                type="button" aria-pressed={form.joinMode === 'open'}
                className={form.joinMode === 'open' ? 'communities-segment communities-segment-active' : 'communities-segment'}
                onClick={() => setForm({ ...form, joinMode: 'open', error: null })}
              >
                Anyone
              </button>
              <button
                type="button" aria-pressed={form.joinMode === 'approval'}
                className={form.joinMode === 'approval' ? 'communities-segment communities-segment-active' : 'communities-segment'}
                onClick={() => setForm({ ...form, joinMode: 'approval', error: null })}
              >
                Approval needed
              </button>
            </div>
            <small>
              {form.joinMode === 'approval'
                ? 'People request to join; you or an admin approves each request in Members.'
                : 'Anyone signed in joins immediately.'}
            </small>
          </div>
        )}
        {form.error ? (
          <p id="community-form-error" className="communities-inline-error" role="alert">{form.error}</p>
        ) : formHint ? (
          <p id="community-form-hint" className="communities-form-hint" aria-live="polite">{formHint}</p>
        ) : null}
        <div className="communities-dialog-actions">
          <button type="button" className="communities-secondary-btn" disabled={form.busy} onClick={closeForm}>Cancel</button>
          <button type="button" className="communities-primary-btn" disabled={form.busy || !!formInvalid} aria-describedby={formDescribedBy} onClick={submitForm}>
            {form.busy ? 'Saving…' : form.mode === 'create' ? 'Create community' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  )

  const confirmCopy = confirmState && openData ? {
    delete: {
      title: `Delete “${openData.name}”?`,
      body: 'The community, its group links, members and announcements will be removed. The groups and their messages stay untouched.',
      action: 'Delete community',
    },
    unlink: {
      title: `Unlink “${confirmState.groupTitle || 'Group'}”?`,
      body: 'This group will no longer be part of the community. People who only had access through this group will lose access to its announcements. The group itself stays untouched.',
      action: 'Unlink group',
    },
    removeMember: {
      title: `Remove ${confirmState.userName || 'this member'}?`,
      body: `They will lose access to “${openData.name}” announcements and groups. They can rejoin later if the community is public or they get a new invite.`,
      action: 'Remove member',
    },
    transfer: {
      title: `Transfer ownership to ${confirmState.userName || 'this member'}?`,
      body: 'They become the owner with full control, including deleting the community. You stay on as an admin.',
      action: 'Transfer ownership',
    },
    revokeInvite: {
      title: 'Revoke the invite link?',
      body: 'Nobody can join with the current link or QR code after this. People who already joined stay members.',
      action: 'Revoke link',
    },
    deleteAnnouncement: {
      title: 'Delete this announcement?',
      body: confirmState.announcementText
        ? `“${confirmState.announcementText.slice(0, 120)}${confirmState.announcementText.length > 120 ? '…' : ''}” will be removed from announcements. Group messages stay untouched.`
        : 'It will be removed from announcements. Group messages stay untouched.',
      action: 'Delete announcement',
    },
    leave: {
      title: `Leave “${openData.name}”?`,
      body: openData.role === 'pending'
        ? 'Your join request will be cancelled.'
        : 'You will lose access to its announcements and groups. You can rejoin later if it stays public or you get an invite.',
      action: openData.role === 'pending' ? 'Cancel request' : 'Leave community',
    },
  }[confirmState.kind] : null

  const confirmDialog = confirmState && openData && confirmCopy && (
    <div className="communities-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !confirmState.busy) closeConfirm() }}>
      <div ref={confirmRef} className="communities-dialog communities-dialog-small" role="alertdialog" aria-modal="true" aria-labelledby="community-confirm-title" aria-describedby="community-confirm-desc" tabIndex={-1}>
        <h2 id="community-confirm-title">{confirmCopy.title}</h2>
        <p id="community-confirm-desc" className="communities-dialog-copy">{confirmCopy.body}</p>
        {confirmState.error && <p className="communities-inline-error" role="alert">{confirmState.error}</p>}
        <div className="communities-dialog-actions">
          <button type="button" className="communities-secondary-btn" disabled={confirmState.busy} onClick={closeConfirm} autoFocus>Cancel</button>
          <button type="button" className="communities-danger-btn" disabled={confirmState.busy} onClick={runConfirm}>
            {confirmState.busy ? 'Working…' : confirmCopy.action}
          </button>
        </div>
      </div>
    </div>
  )

  const runSharedConfirm = async () => {
    if (!sharedConfirm || sharedConfirm.busy) return
    const pending = sharedConfirm
    setSharedConfirm({ ...pending, busy: true })
    try {
      if (pending.kind === 'block') {
        const r = await (blockApi as any).block(pending.userId)
        // Phase 52: null/malformed response is not a block.
        if (r?.success !== true) throw new Error(r?.message || 'Failed')
        setNotice({ kind: 'status', text: `Blocked ${pending.userName}. They can no longer message you directly.` })
      } else if (pending.kind === 'discoverLeave') {
        await leaveCommunity(pending.community)
      } else {
        await manageInvite(pending.community, 'create')
      }
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not block this person.') })
    } finally {
      setSharedConfirm(null)
    }
  }

  const sharedConfirmDialog = sharedConfirm && (
    <ConfirmDialog
      title={
        sharedConfirm.kind === 'block'
          ? `Block ${sharedConfirm.userName}?`
          : sharedConfirm.kind === 'regenerateInvite'
            ? 'Regenerate invite link?'
            : sharedConfirm.community.role === 'pending'
              ? `Cancel join request to “${sharedConfirm.community.name}”?`
              : `Leave “${sharedConfirm.community.name}”?`
      }
      body={
        sharedConfirm.kind === 'block'
          ? `${sharedConfirm.userName} will no longer be able to message you directly. They stay in this community unless an admin removes them.`
          : sharedConfirm.kind === 'regenerateInvite'
            ? 'The old invite link and QR code will stop working immediately — anyone who has them will no longer be able to join. People who already joined stay members.'
            : sharedConfirm.community.role === 'pending'
              ? 'Your join request will be cancelled. You can request again later while the community stays public.'
              : 'You will lose access to its announcements and groups. You can rejoin later if it stays public or you get an invite.'
      }
      confirmLabel={
        sharedConfirm.kind === 'block'
          ? 'Block'
          : sharedConfirm.kind === 'regenerateInvite'
            ? 'Regenerate link'
            : sharedConfirm.community.role === 'pending'
              ? 'Cancel request'
              : 'Leave community'
      }
      busy={sharedConfirm.busy}
      onCancel={() => { if (!sharedConfirm.busy) setSharedConfirm(null) }}
      onConfirm={runSharedConfirm}
    />
  )

  const reportDialog = report && openData && (
    <div className="communities-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !report.busy) closeReport() }}>
      <div ref={reportRef} className="communities-dialog communities-dialog-small" role="dialog" aria-modal="true" aria-labelledby="community-report-title" tabIndex={-1}>
        <DialogHeader
          titleId="community-report-title"
          title={`Report ${report.targetName}`}
          closeLabel="Close report"
          closeDisabled={report.busy}
          onClose={closeReport}
        />
        <p className="communities-dialog-copy">
          Reports go to the Kronizen team for review. The community will not be told who reported.
        </p>
        <label className="communities-field">
          <span>Reason</span>
          <select
            value={report.reason}
            onChange={(e) => setReport({ ...report, reason: e.target.value, error: null })}
            aria-label="Report reason"
          >
            {REPORT_REASONS.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="communities-field">
          <span>Details <em>optional</em></span>
          <textarea
            value={report.details}
            maxLength={1000}
            rows={3}
            onChange={(e) => setReport({ ...report, details: e.target.value, error: null })}
            placeholder="What happened?"
            aria-label="Report details"
          />
        </label>
        {report.error && <p className="communities-inline-error" role="alert">{report.error}</p>}
        <div className="communities-dialog-actions">
          <button type="button" className="communities-secondary-btn" disabled={report.busy} onClick={closeReport}>Cancel</button>
          <button type="button" className="communities-danger-btn" disabled={report.busy} onClick={submitReport}>
            {report.busy ? 'Sending…' : 'Submit report'}
          </button>
        </div>
      </div>
    </div>
  )

  /* ═══════════ DETAIL ═══════════ */
  if (openData) {
    const c = openData
    const role = communityRole(c, user?.id)
    const isOwner = role === 'owner' || c.role === 'owner'
    const isAdmin = c.role === 'admin'
    const manage = canManage(c, user?.id)
    /* Access = owner / admin / joined / linked. Pending requests and
       public previews are metadata-only until access is granted. */
    const hasAccess = hasAccessRole(c, user?.id) ||
      (c.role == null && lists.some((x) => x.id === c.id))
    const myRoleLabel = roleLabel(c, user?.id) || (hasAccess ? 'Member' : null)
    const groupTotal = c.group_count ?? c.groups.length
    const st = communityStats(c, convById)
    const members = [...st.knownMembers].sort((a, b) =>
      String(a.display_name || a.username || '').localeCompare(String(b.display_name || b.username || '')),
    )
    const onlineMembers = members.filter((m: any) => m.is_online)
    const linkedIds = new Set(c.groups.map((g) => g.id))
    linkedGroupIdsRef.current = linkedIds
    const linkable = myGroups
      .filter((g: any) => !linkedIds.has(g.id))
      .filter((g: any) => (g.title || 'Group').toLowerCase().includes(pickerQuery.trim().toLowerCase()))
    const activity = c.groups
      .map((g) => ({ g, conv: convById.get(g.id) }))
      .filter(({ conv }) => conv?.last_message)
      .sort((a, b) => String(b.conv.last_message.created_at || '').localeCompare(String(a.conv.last_message.created_at || '')))
      .slice(0, 5)
    const visibleMembers = showAllMembers ? members : members.slice(0, 50)
    const annItems = threads[c.id] || []
    /* Phase 22.1: legacy 📢 items have no announcement row, so the
       backend cannot react/pin/edit them. The system pill must not
       promise reactions the thread cannot actually take. */
    const hasRealAnn = annItems.some((a: any) => a.kind === 'announcement' && a.announcement_id != null)
    const hasLegacyAnn = annItems.some((a: any) => a.kind === 'legacy')
    const pinnedAnns = pinnedAnnouncements(annItems)
    const pinnedCurrent = pinnedAnns.length ? pinnedAnns[pinnedIdx % pinnedAnns.length] : null
    const annEntries = buildAnnouncementEntries(annItems, user?.id)

    const groupRow = (g: Community['groups'][number]) => {
      const conv = convById.get(g.id)
      const last = conv?.last_message
      const online = (Array.isArray(conv?.members) ? conv.members : []).filter((m: any) => m.is_online).length
      return (
        <li key={g.id} className="communities-group-row">
          <button type="button" className="communities-group-main" onClick={() => onOpenChat(g.id)}>
            {avatar(g.title, g.avatar_url || conv?.avatar_url)}
            <span className="communities-row-text">
              <span className="communities-row-title">
                <span>{g.title}</span>
                {last?.created_at && <time>{fmtDay(last.created_at)}</time>}
              </span>
              {last?.content && (
                <span className="communities-row-preview">
                  {last.sender_username ? `~ ${last.sender_username}: ` : ''}
                  {prettyPreview(last.content)?.slice(0, 80) || 'Attachment'}
                </span>
              )}
              <span className="communities-row-meta">
                {plural(g.member_count, 'member')}
                {online > 0 && <> · {plural(online, 'member')} online</>}
              </span>
            </span>
            <ChevronRight className="w-4 h-4 communities-chevron" aria-hidden="true" />
          </button>
          {manage && (
            <button
              type="button"
              className="communities-icon-btn communities-unlink-btn"
              aria-label={`Unlink ${g.title}`}
              onClick={(e) => openConfirm({ kind: 'unlink', groupId: g.id, groupTitle: g.title, error: null, busy: false }, e.currentTarget)}
            >
              <Unlink className="w-4 h-4" />
            </button>
          )}
        </li>
      )
    }

    const rosterData = roster[c.id]
    const rosterMembers = rosterData?.members || null
    const displayMembers = (rosterMembers || members).filter((m: any) => {
      const q = memberQuery.trim().toLowerCase()
      if (!q || rosterMembers) return true
      return (m.display_name || '').toLowerCase().includes(q) ||
        (m.username || '').toLowerCase().includes(q)
    })
    const displayOnline = displayMembers.filter((m: any) => m.is_online)
    const memberRoleOf = (m: any): string =>
      m.role || (m.user_id === c.owner_id ? 'owner' : 'linked')

    const memberRow = (m: any) => {
      const mRole = memberRoleOf(m)
      const name = m.display_name || m.username || 'Member'
      const busy = memberBusyId === m.user_id
      return (
        <li key={m.user_id} className="communities-member-row communities-member-row-actions">
          <button type="button" disabled={!m.username} onClick={() => m.username && openProfile(m.username)} aria-label={`View ${name}'s profile`} className="communities-member-avatar-wrap" style={{ minWidth: 44, minHeight: 44, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', padding: 0, cursor: m.username ? 'pointer' : 'default' }}>
            {avatar(name, m.avatar_url, 'sm')}
            {m.is_online && <span className="communities-online-dot" aria-label="Online" />}
          </button>
          <span className="communities-row-text">
            <button type="button" disabled={!m.username} onClick={() => m.username && openProfile(m.username)} aria-label={`View ${name}'s profile`} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: m.username ? 'pointer' : 'default', minHeight: 44 }}>
              <span className="communities-member-name">{name}</span>
              {m.username && m.display_name !== m.username && <span className="communities-row-meta" style={{ display: 'block' }}>@{m.username}</span>}
            </button>
            <span className="communities-member-actions">
              {isOwner && mRole === 'member' && (
                <button type="button" disabled={busy}
                  onClick={() => memberAction(c, m.user_id,
                    () => (communityApi as any).setMemberRole(c.id, m.user_id, 'admin'),
                    `${name} is now an admin.`)}>
                  <Shield className="w-3.5 h-3.5" /> Make admin
                </button>
              )}
              {isOwner && mRole === 'admin' && (
                <button type="button" disabled={busy}
                  onClick={() => memberAction(c, m.user_id,
                    () => (communityApi as any).setMemberRole(c.id, m.user_id, 'member'),
                    `${name} is now a member.`)}>
                  Remove admin
                </button>
              )}
              {isOwner && (mRole === 'member' || mRole === 'admin') && (
                <button type="button" disabled={busy}
                  onClick={(e) => openConfirm({ kind: 'transfer', userId: m.user_id, userName: name, error: null, busy: false }, e.currentTarget)}>
                  Transfer ownership
                </button>
              )}
              {manage && mRole !== 'owner' && m.user_id !== user?.id &&
                (isOwner || mRole === 'member') && (mRole === 'member' || mRole === 'admin') && (
                <button type="button" disabled={busy}
                  onClick={(e) => openConfirm({ kind: 'removeMember', userId: m.user_id, userName: name, error: null, busy: false }, e.currentTarget)}>
                  Remove
                </button>
              )}
              {m.user_id !== user?.id && (
                <button type="button"
                  onClick={(e) => openReport({ targetUserId: m.user_id, targetName: name, reason: 'spam', details: '', error: null, busy: false }, e.currentTarget)}>
                  <Flag className="w-3.5 h-3.5" /> Report
                </button>
              )}
              {m.user_id !== user?.id && typeof (blockApi as any)?.block === 'function' && (
                <button type="button" disabled={busy}
                  onClick={() => setSharedConfirm({ kind: 'block', userId: m.user_id, userName: name, busy: false })}>
                  Block
                </button>
              )}
            </span>
          </span>
          {mRole === 'owner' && <span className="communities-pill">Owner</span>}
          {mRole === 'admin' && <span className="communities-pill"><Shield className="w-3 h-3" /> Admin</span>}
          {mRole === 'linked' && <span className="communities-pill communities-pill-quiet">Via group</span>}
          {m.user_id === user?.id && <span className="communities-pill communities-pill-quiet">You</span>}
          {m.is_online && <span className="communities-online-label">Online</span>}
        </li>
      )
    }
    return (
      <section className="communities-panel kz29-panel" aria-label={`Community ${c.name}`}>
        <PanelHeader
          title={c.name}
          description="Community"
          leading={<BackButton label="Back to communities" onClick={closeDetail} />}
          actions={<>
            <div className="communities-menu-wrap">
              <button
                ref={menuBtnRef}
                type="button"
                className="panel-nav-btn"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="Community options"
                onClick={() => setMenuOpen((v) => !v)}
              >
                <MoreVertical className="w-5 h-5" />
              </button>
              {menuOpen && (
                <>
                  <div className="communities-menu-scrim" onClick={() => { setMenuOpen(false); menuBtnRef.current?.focus({ preventScroll: true, focusVisible: true } as FocusOptions) }} />
                  <div className="communities-menu kryzen-menu-popover" role="menu" aria-label="Community options" onKeyDown={handleMenuKeyDown}>
                    {manage && (
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openForm(blankForm('edit', c), menuBtnRef.current) }}>
                        <Pencil className="w-4 h-4" /> Edit community
                      </button>
                    )}
                    {hasAccess && (
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); toggleMute(c) }}>
                        {c.muted ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                        {c.muted ? 'Unmute notifications' : 'Mute notifications'}
                      </button>
                    )}
                    {!isOwner && (
                      <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openReport({ targetName: `“${c.name}”`, reason: 'spam', details: '', error: null, busy: false }, menuBtnRef.current) }}>
                        <Flag className="w-4 h-4" /> Report community
                      </button>
                    )}
                    {(c.role === 'member' || c.role === 'admin' || c.role === 'pending') && (
                      <button type="button" role="menuitem" className="communities-menu-danger" onClick={() => { setMenuOpen(false); openConfirm({ kind: 'leave', error: null, busy: false }, menuBtnRef.current) }}>
                        <X className="w-4 h-4" /> {c.role === 'pending' ? 'Cancel join request' : 'Leave community'}
                      </button>
                    )}
                    {isOwner && (
                      <button type="button" role="menuitem" className="communities-menu-danger" onClick={() => { setMenuOpen(false); openConfirm({ kind: 'delete', error: null, busy: false }, menuBtnRef.current) }}>
                        <Trash2 className="w-4 h-4" /> Delete community
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </>}
        />

        <div className="communities-scroll">
          {(c.cover_url || true) && (
            <div
              className="communities-cover"
              aria-hidden="true"
              style={{
                background: c.cover_url
                  ? undefined
                  : `linear-gradient(120deg, ${COMMUNITY_THEME_GRADIENTS[communityTheme(c)][0]}, ${COMMUNITY_THEME_GRADIENTS[communityTheme(c)][1]})`,
              }}
            >
              {c.cover_url && <img src={c.cover_url} alt="" loading="lazy" />}
            </div>
          )}
          <div className="communities-hero communities-hero-compact">
            {communityAvatar(c, 'md', `community-avatar-${c.id}`)}
            <div className="communities-hero-text">
              <h1>{c.name}</h1>
              <p>{c.description || 'No description yet.'}</p>
              <div className="communities-hero-meta">
                {myRoleLabel && <span className="communities-pill">{myRoleLabel}</span>}
                <span className="communities-pill communities-pill-quiet">{c.is_public ? 'Public' : 'Private'}</span>
                {c.is_public && c.join_mode === 'approval' && (
                  <span className="communities-pill communities-pill-quiet">Approval to join</span>
                )}
                {c.muted && <span className="communities-pill communities-pill-quiet">Muted</span>}
                {tagPills(c)}
                <span>{plural(groupTotal, 'group')} · {membersLabel(c, peopleLabel(st))}</span>
                {st.knownOnline > 0 && <span>{plural(st.knownOnline, 'member')} online</span>}
              </div>
              {c.role === 'pending' && (
                <div className="communities-callout">
                  <p>Your join request is waiting for the owner or an admin to approve.</p>
                  <button
                    type="button"
                    disabled={membershipBusyId === c.id}
                    onClick={(e) => openConfirm({ kind: 'leave', error: null, busy: false }, e.currentTarget)}
                  >
                    Cancel request
                  </button>
                </div>
              )}
              {!hasAccess && c.role !== 'pending' && c.is_public && (
                <div className="communities-callout">
                  <p>
                    {c.join_mode === 'approval'
                      ? 'Request to join — announcements and groups open after approval.'
                      : 'Join to read announcements and see this community’s groups.'}
                  </p>
                  <button type="button" disabled={membershipBusyId === c.id} onClick={() => joinCommunity(c)}>
                    {membershipBusyId === c.id
                      ? 'Working…'
                      : c.join_mode === 'approval'
                        ? 'Request to join'
                        : 'Join community'}
                  </button>
                </div>
              )}
              {members.length > 0 && memberCluster(members)}
            </div>
          </div>

          <div className="communities-tabs" role="tablist" aria-label="Community sections" {...swipeTabHandlers(DETAIL_TABS.findIndex((t) => t.id === detailTab), DETAIL_TABS.length, (i) => setDetailTab(DETAIL_TABS[i].id))}>
            {DETAIL_TABS.map((t, i) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`community-tab-${t.id}`}
                aria-selected={detailTab === t.id}
                aria-controls={`community-panel-${t.id}`}
                tabIndex={detailTab === t.id ? 0 : -1}
                className={detailTab === t.id ? 'communities-tab communities-tab-active' : 'communities-tab'}
                onClick={() => {
                  setDetailTab(t.id)
                  if (t.id === 'members' && hasAccess) loadRoster(c.id, memberQuery)
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
                  e.preventDefault()
                  const next = DETAIL_TABS[(i + (e.key === 'ArrowRight' ? 1 : DETAIL_TABS.length - 1)) % DETAIL_TABS.length]
                  setDetailTab(next.id)
                  requestAnimationFrame(() => document.getElementById(`community-tab-${next.id}`)?.focus())
                }}
              >
                {t.label}
                {t.id === 'groups' && st.groups > 0 && <span>{st.groups}</span>}
              </button>
            ))}
          </div>

          {noticeBar}

          {detailTab === 'home' && (
            <div role="tabpanel" id="community-panel-home" aria-labelledby="community-tab-home" className="communities-detail-body">
              <section aria-labelledby="community-announcements-title">
                <div className="communities-section-head">
                  <h2 id="community-announcements-title"><Megaphone className="w-4 h-4" /> Announcements</h2>
                  {annItems.length > 0 && <span>{annItems.length}</span>}
                </div>
                <div className="communities-annchat">
                  {threadError[c.id] && annItems.length > 0 && (
                    <p className="communities-notice communities-notice-alert" role="alert">
                      <span>Couldn’t refresh announcements. Showing the last loaded ones.</span>
                      <button type="button" onClick={() => loadThread(c.id)}>Try again</button>
                    </p>
                  )}
                  {hasAccess && pinnedCurrent && (
                    <button
                      type="button"
                      className="communities-pinned-banner"
                      aria-label={`Pinned announcement${pinnedAnns.length > 1 ? ` ${pinnedIdx % pinnedAnns.length + 1} of ${pinnedAnns.length}` : ''}: ${pinnedCurrent.text || ''}. Tap to view.`}
                      onClick={() => {
                        jumpToAnnouncement(pinnedCurrent.announcement_id)
                        if (pinnedAnns.length > 1) setPinnedIdx((i) => i + 1)
                      }}
                    >
                      <Pin className="w-4 h-4" aria-hidden="true" />
                      <span className="communities-pinned-banner-text">
                        <strong>Pinned announcement{pinnedAnns.length > 1 ? ` · ${pinnedIdx % pinnedAnns.length + 1}/${pinnedAnns.length}` : ''}</strong>
                        <span>{pinnedCurrent.text}</span>
                      </span>
                    </button>
                  )}
                  <div
                    ref={threadRef}
                    className="communities-thread communities-annchat-thread"
                    aria-label="Announcement thread"
                    aria-live="polite"
                    aria-busy={!!threadLoading[c.id]}
                    onScroll={onThreadScroll}
                  >
                    {!hasAccess ? (
                      <div className="communities-annchat-notice" role="status">
                        <Megaphone className="w-5 h-5" aria-hidden="true" />
                        <p>
                          {c.role === 'pending'
                            ? 'Announcements open after your join request is approved.'
                            : 'Announcements open after you join this community.'}
                        </p>
                      </div>
                    ) : threadLoading[c.id] && annItems.length === 0 ? (
                      <div className="communities-thread-skeleton" role="status" aria-label="Loading announcements">
                        <span /><span /><span />
                      </div>
                    ) : threadError[c.id] && annItems.length === 0 ? (
                      <div className="communities-inline-state" role="alert">
                        <p>Couldn’t load announcements.</p>
                        <button type="button" onClick={() => loadThread(c.id)}>Try again</button>
                      </div>
                    ) : (
                      <>
                        <p className="communities-annchat-system">
                          {hasLegacyAnn && !hasRealAnn
                            ? 'Only admins can send announcements here · reactions open on new announcements'
                            : 'Only admins can send announcements here · everyone can react'}
                        </p>
                        {annItems.length === 0 && !pendingAnn && (
                          <div className="communities-annchat-notice" role="status">
                            <Megaphone className="w-5 h-5" aria-hidden="true" />
                            <p><strong>No announcements yet.</strong></p>
                            <p>{manage
                              ? 'Send the first one below — it stays here and notifies community members. It is not sent to linked groups.'
                              : 'Owner and admin announcements will appear here.'}</p>
                          </div>
                        )}
                        {annEntries.map((entry) => {
                          if (entry.type === 'date') {
                            return (
                              <p key={entry.key} className="communities-annchat-date">
                                <span>{entry.label}</span>
                              </p>
                            )
                          }
                          const a = entry.item
                          const mine = entry.mine
                          const isAnn = a.kind === 'announcement' && a.announcement_id != null
                          const editing = isAnn && editingAnn?.id === a.announcement_id
                          const editText = editing ? editingAnn!.text : ''
                          const senderName = a.sender_display_name || a.sender_username || 'Admin'
                          const visibleReactions = (a.reactions || []).filter((r: any) => r.count > 0)
                          const menuOpenHere = isAnn && annMenu?.id === a.announcement_id
                          return (
                            <div
                              key={entry.key}
                              data-announcement={a.announcement_id ?? a.id}
                              className={[
                                'communities-bubble-row',
                                mine ? 'communities-bubble-mine' : '',
                                entry.groupStart ? 'communities-bubble-group-start' : '',
                                highlightAnnId === (a.announcement_id ?? a.id) ? 'communities-bubble-highlight' : '',
                              ].filter(Boolean).join(' ')}
                            >
                              <LongPressable
                                className="communities-bubble-wrap"
                                onLongPress={isAnn ? () => openAnnMenu(
                                  a.announcement_id,
                                  document.querySelector<HTMLElement>(`[data-ann-menu-btn="${a.announcement_id}"]`),
                                ) : undefined}
                              >
                                <div className={`communities-bubble${entry.groupStart ? ' communities-bubble-first' : ''}${entry.groupEnd ? ' communities-bubble-last' : ''}${isAnn ? ' communities-bubble-has-menu' : ' communities-bubble-legacy-item'}`}>
                                  <div className="communities-bubble-head">
                                    {avatar(senderName, a.sender_avatar, 'chat')}
                                    <span className="communities-bubble-sender">{mine ? 'You' : senderName}</span>
                                    <span className="communities-bubble-handle">
                                      {a.sender_username ? `@${a.sender_username}` : 'Admin'}
                                    </span>
                                  </div>
                                  {isAnn && (
                                    <button
                                      type="button"
                                      data-ann-menu-btn={a.announcement_id}
                                      className="communities-bubble-menu-btn"
                                      aria-label={`Announcement options${mine ? ' for your announcement' : ` from ${senderName}`}`}
                                      aria-haspopup="menu"
                                      aria-expanded={menuOpenHere}
                                      onClick={(e) => (menuOpenHere ? closeAnnMenu() : openAnnMenu(a.announcement_id, e.currentTarget))}
                                    >
                                      <ChevronDown className="w-4 h-4" aria-hidden="true" />
                                    </button>
                                  )}
                                  {a.media_url && a.media_type === 'image' && (
                                    <img className="communities-ann-media" src={a.media_url} alt="" loading="lazy" />
                                  )}
                                  {editing ? (
                                    <div className="communities-ann-edit">
                                      <textarea
                                        value={editText}
                                        maxLength={2000}
                                        rows={3}
                                        autoFocus
                                        aria-label="Edit announcement"
                                        onChange={(e) => setEditingAnn({ id: a.announcement_id, text: e.target.value })}
                                      />
                                      <div className="communities-ann-actions">
                                        <button type="button" disabled={annBusyId === a.announcement_id || !editText.trim()}
                                          onClick={() => announcementAction(c, a.announcement_id,
                                            () => (communityApi as any).editAnnouncement(c.id, a.announcement_id, editText.trim()),
                                            'Announcement updated.').then(() => setEditingAnn(null))}>
                                          Save
                                        </button>
                                        <button type="button" onClick={() => setEditingAnn(null)}>Cancel</button>
                                      </div>
                                    </div>
                                  ) : (
                                    <p className="communities-bubble-text">{a.text}</p>
                                  )}
                                  {!isAnn && (
                                    <span className="communities-bubble-legacy-tag">Earlier announcement</span>
                                  )}
                                  {a.media_url && a.media_type !== 'image' &&
                                    annFileCard(a.media_url, a.media_name, a.media_size)}
                                  <span className="communities-bubble-meta">
                                    {a.is_pinned && <Pin className="w-3 h-3" aria-label="Pinned" />}
                                    {(a.groups?.length ?? 0) > 1 && <span>{plural(a.groups.length, 'group')} · </span>}
                                    {a.is_edited && <span>Edited · </span>}
                                    <time>{entry.timeLabel}</time>
                                  </span>
                                  {visibleReactions.length > 0 && (
                                    <span className="communities-bubble-reactions">
                                      {visibleReactions.map((r: any) => (
                                        <button
                                          key={r.emoji}
                                          type="button"
                                          aria-pressed={!!r.mine}
                                          aria-label={`React ${r.emoji}, ${r.count}`}
                                          className={r.mine ? 'communities-react-chip communities-react-mine' : 'communities-react-chip'}
                                          disabled={annBusyId === a.announcement_id}
                                          onClick={() => announcementAction(c, a.announcement_id,
                                            () => (communityApi as any).reactAnnouncement(c.id, a.announcement_id, r.emoji))}
                                        >
                                          {r.emoji} {r.count}
                                        </button>
                                      ))}
                                    </span>
                                  )}
                                </div>
                                {menuOpenHere && (
                                  <>
                                    <div className="communities-menu-scrim" onMouseDown={closeAnnMenu} />
                                    <div
                                      ref={annMenuRef}
                                      className="communities-ann-menu"
                                      role="menu"
                                      aria-label="Announcement options"
                                      style={{ top: annMenu!.top, left: annMenu!.left }}
                                      onKeyDown={handleMenuKeyDown}
                                    >
                                      <div className="communities-ann-menu-reactions" role="group" aria-label="React">
                                        {ANNOUNCE_REACTIONS.map((emoji) => {
                                          const r = (a.reactions || []).find((x: any) => x.emoji === emoji)
                                          return (
                                            <button
                                              key={emoji}
                                              type="button"
                                              role="menuitem"
                                              aria-pressed={!!r?.mine}
                                              aria-label={`React ${emoji}${r?.count ? `, ${r.count}` : ''}`}
                                              className={r?.mine ? 'communities-ann-menu-react communities-react-mine' : 'communities-ann-menu-react'}
                                              disabled={annBusyId === a.announcement_id}
                                              onClick={() => {
                                                setAnnMenu(null)
                                                restoreFocus(annMenuOpenerRef.current)
                                                announcementAction(c, a.announcement_id,
                                                  () => (communityApi as any).reactAnnouncement(c.id, a.announcement_id, emoji))
                                              }}
                                            >
                                              {emoji}
                                            </button>
                                          )
                                        })}
                                      </div>
                                      {manage && (
                                        <button type="button" role="menuitem" disabled={annBusyId === a.announcement_id}
                                          onClick={() => {
                                            setAnnMenu(null)
                                            restoreFocus(annMenuOpenerRef.current)
                                            announcementAction(c, a.announcement_id,
                                              () => (communityApi as any).pinAnnouncement(c.id, a.announcement_id, !a.is_pinned),
                                              a.is_pinned ? 'Announcement unpinned.' : 'Announcement pinned.')
                                          }}>
                                          <Pin className="w-4 h-4" /> {a.is_pinned ? 'Unpin' : 'Pin'}
                                        </button>
                                      )}
                                      {mine && !editing && (
                                        <button type="button" role="menuitem"
                                          onClick={() => { setAnnMenu(null); setEditingAnn({ id: a.announcement_id, text: a.text }) }}>
                                          <Pencil className="w-4 h-4" /> Edit
                                        </button>
                                      )}
                                      {(mine || manage) && (
                                        <button type="button" role="menuitem" className="communities-menu-danger"
                                          onClick={() => {
                                            setAnnMenu(null)
                                            openConfirm(
                                              { kind: 'deleteAnnouncement', announcementId: a.announcement_id, announcementText: a.text, error: null, busy: false },
                                              annMenuOpenerRef.current,
                                            )
                                          }}>
                                          <Trash2 className="w-4 h-4" /> Delete
                                        </button>
                                      )}
                                    </div>
                                  </>
                                )}
                              </LongPressable>
                            </div>
                          )
                        })}
                        {pendingAnn && pendingAnn.communityId === c.id && (
                          <div className="communities-bubble-row communities-bubble-mine communities-bubble-group-start">
                            <div className="communities-bubble-wrap">
                              <div className={`communities-bubble communities-bubble-first communities-bubble-last${pendingAnn.status === 'failed' ? ' communities-bubble-failed' : ''}`}>
                                <div className="communities-bubble-head">
                                  {avatar(user?.display_name || user?.username || 'You', (user as any)?.avatar_url, 'chat')}
                                  <span className="communities-bubble-sender">You</span>
                                  <span className="communities-bubble-handle">
                                    {user?.username ? `@${user.username}` : 'Admin'}
                                  </span>
                                </div>
                                {pendingAnn.attach?.type === 'image' && (
                                  <img className="communities-ann-media" src={pendingAnn.attach.url} alt="" />
                                )}
                                <p className="communities-bubble-text">{pendingAnn.text}</p>
                                {pendingAnn.attach?.type === 'file' &&
                                  annFileCard(pendingAnn.attach.url, pendingAnn.attach.name, pendingAnn.attach.size)}
                                <span className="communities-bubble-meta">
                                  {pendingAnn.status === 'sending' ? 'Sending…' : 'Not sent'}
                                </span>
                                {pendingAnn.status === 'failed' && (
                                  <span className="communities-bubble-retry">
                                    <button type="button" disabled={sendingId === c.id}
                                      onClick={() => void sendAnnouncement(c, pendingAnn.text, pendingAnn.attach)}>
                                      Retry
                                    </button>
                                    <button type="button" onClick={() => { setPendingAnn(null); setAnnounceError(null) }}>
                                      Discard
                                    </button>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  {showJump && hasAccess && (
                    <button
                      type="button"
                      className="communities-annchat-jump"
                      aria-label={hasNewBelow ? 'New announcement below — jump to latest' : 'Jump to latest announcement'}
                      onClick={() => scrollThreadToBottom(true)}
                    >
                      <ChevronDown className="w-5 h-5" aria-hidden="true" />
                      {hasNewBelow && <span className="communities-annchat-jump-dot" aria-hidden="true" />}
                    </button>
                  )}
                  {manage ? (
                    <div className="communities-annchat-footer">
                      {announceAttach[c.id] && (
                        <div className="communities-ann-media-preview">
                          {announceAttach[c.id]!.type === 'image'
                            ? <img src={announceAttach[c.id]!.url} alt="" />
                            : annFileCard(announceAttach[c.id]!.url, announceAttach[c.id]!.name, announceAttach[c.id]!.size)}
                          <button type="button" aria-label="Remove announcement attachment"
                            onClick={() => setAnnounceAttach((m) => ({ ...m, [c.id]: null }))}>
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                      <div className="communities-composer">
                        <label className="communities-attach-btn" aria-label="Attach image or document to announcement">
                          <Paperclip className="w-5 h-5" />
                          <input
                            type="file"
                            accept="image/*,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip"
                            className="sr-only"
                            aria-label="Attach image or document to announcement"
                            onChange={(e) => {
                              const f = e.target.files?.[0]
                              if (f) void uploadAnnouncementAttach(f, c)
                              e.target.value = ''
                            }}
                          />
                        </label>
                        <textarea
                          ref={(el) => { announceRefs.current[c.id] = el }}
                          value={drafts[c.id] || ''}
                          rows={1}
                          maxLength={2000}
                          aria-label="Write an announcement"
                          placeholder="Write an announcement…"
                          onChange={(e) => {
                            setDrafts((d) => ({ ...d, [c.id]: e.target.value }))
                            setAnnounceError(null)
                            const el = e.target
                            el.style.height = 'auto'
                            el.style.height = `${Math.min(el.scrollHeight, 128)}px`
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault()
                              announce(c)
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="communities-send-btn"
                          disabled={sendingId === c.id || !(drafts[c.id] || '').trim()}
                          aria-label="Send announcement"
                          onClick={() => announce(c)}
                        >
                          <Send className="w-5 h-5" />
                        </button>
                      </div>
                      <p className="communities-composer-hint">
                        {'Stays in announcements · notifies members · not sent to groups'}
                        {' · '}{(drafts[c.id] || '').trim().length}/2000
                        {uploading === 'announce' ? ' · Uploading attachment…' : ''}
                      </p>
                      {announceError && !pendingAnn && <p className="communities-inline-error" role="alert">{announceError}</p>}
                    </div>
                  ) : hasAccess ? (
                    <p className="communities-readonly communities-annchat-readonly">
                      <Megaphone className="w-4 h-4" aria-hidden="true" />
                      {hasLegacyAnn && !hasRealAnn
                        ? 'Only community admins can send announcements here.'
                        : 'You can react to announcements, but only community admins can send them.'}
                    </p>
                  ) : null}
                </div>
              </section>

              <section aria-labelledby="community-activity-title">
                <div className="communities-section-head">
                  <h2 id="community-activity-title">Recent activity</h2>
                </div>
                {activity.length === 0 ? (
                  <p className="communities-quiet">No recent group activity to show.</p>
                ) : (
                  <ul className="communities-list-card">
                    {activity.map(({ g, conv }: any) => (
                      <li key={conv.last_message.id}>
                        <button type="button" className="communities-activity-row" onClick={() => onOpenChat(g.id)}>
                          <span className="communities-row-text">
                            <span className="communities-row-title">
                              <span>{g.title}</span>
                              <time>{fmtDay(conv.last_message.created_at)}</time>
                            </span>
                            <span className="communities-row-preview">
                              {conv.last_message.sender_username ? `~ ${conv.last_message.sender_username}: ` : ''}
                              {prettyPreview(conv.last_message.content)?.slice(0, 80) || 'Attachment'}
                            </span>
                          </span>
                          <ChevronRight className="w-4 h-4 communities-chevron" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {st.groups > 0 && (
                <section aria-labelledby="community-groups-preview-title">
                  <div className="communities-section-head">
                    <h2 id="community-groups-preview-title">Groups</h2>
                    <button type="button" onClick={() => setDetailTab('groups')}>View all</button>
                  </div>
                  <ul className="communities-group-list">{c.groups.slice(0, 3).map(groupRow)}</ul>
                </section>
              )}
            </div>
          )}

          {detailTab === 'groups' && (
            <div role="tabpanel" id="community-panel-groups" aria-labelledby="community-tab-groups" className="communities-detail-body">
              {!hasAccess ? (
                <div className="communities-empty">
                  <Users className="w-7 h-7" />
                  <h2>{plural(groupTotal, 'linked group')}</h2>
                  <p>{c.role === 'pending' ? 'Groups open after your join request is approved.' : 'Join this community to see its groups.'}</p>
                  {c.role !== 'pending' && (
                    <button type="button" className="communities-primary-btn" disabled={membershipBusyId === c.id} onClick={() => joinCommunity(c)}>
                      {membershipBusyId === c.id ? 'Working…' : c.join_mode === 'approval' ? 'Request to join' : 'Join community'}
                    </button>
                  )}
                </div>
              ) : c.groups.length === 0 ? (
                <div className="communities-empty">
                  <Users className="w-7 h-7" />
                  <h2>No groups linked yet</h2>
                  <p>{manage ? 'Link one of your groups so its members can see this community and its announcements.' : 'No groups have been linked yet.'}</p>
                </div>
              ) : (
                <ul className="communities-group-list">{c.groups.map(groupRow)}</ul>
              )}
              {manage && (
                <button
                  type="button"
                  className="communities-add-group-btn"
                  onClick={(e) => openPicker(e.currentTarget)}
                >
                  <UserPlus className="w-5 h-5" /> Add one of your groups
                </button>
              )}
              {!manage && hasAccess && (
                <p className="communities-quiet">Only the owner and admins can link or unlink groups.</p>
              )}
            </div>
          )}

          {detailTab === 'members' && (
            <div role="tabpanel" id="community-panel-members" aria-labelledby="community-tab-members" className="communities-detail-body">
              {!hasAccess ? (
                <div className="communities-empty">
                  <Users className="w-7 h-7" />
                  <h2>{membersLabel(c, 'Members')}</h2>
                  <p>{c.role === 'pending' ? 'The member list opens after your join request is approved.' : 'Join to see the member list.'}</p>
                </div>
              ) : (
                <>
                  <div className="communities-search">
                    <Search className="w-5 h-5" aria-hidden="true" />
                    <input
                      value={memberQuery}
                      onChange={(e) => {
                        setMemberQuery(e.target.value)
                        loadRoster(c.id, e.target.value.trim())
                      }}
                      placeholder="Search members"
                      aria-label="Search members"
                    />
                    {memberQuery && (
                      <button type="button" aria-label="Clear member search"
                        onClick={() => { setMemberQuery(''); loadRoster(c.id, '') }}>
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <p className="communities-quiet">
                    Everyone in this community — owner, joined members and linked-group
                    members, each counted once. Online follows each person’s privacy setting.
                  </p>
                  {rosterError && rosterData && (
                    <p className="communities-notice communities-notice-alert" role="alert">
                      <span>Couldn’t refresh the member list. Showing the last loaded members and join requests.</span>
                      <button type="button" onClick={() => loadRoster(c.id, memberQuery)}>Try again</button>
                    </p>
                  )}
                  {manage && (rosterData?.pending?.length ?? 0) > 0 && (
                    <section aria-labelledby="community-pending-title">
                      <div className="communities-section-head">
                        <h2 id="community-pending-title">Join requests</h2>
                        <span>{rosterData!.pending.length}</span>
                      </div>
                      <ul className="communities-list-card">
                        {rosterData!.pending.map((m: any) => (
                          <li key={m.user_id} className="communities-member-row communities-member-row-actions">
                            {avatar(m.display_name || m.username || '?', m.avatar_url, 'sm')}
                            <span className="communities-row-text">
                              <span className="communities-member-name">{m.display_name || m.username}</span>
                              {m.username && <span className="communities-row-meta">@{m.username}</span>}
                            </span>
                            <span className="communities-pending-actions">
                              <button type="button" className="communities-primary-btn communities-btn-small"
                                disabled={memberBusyId === m.user_id}
                                onClick={() => memberAction(c, m.user_id,
                                  () => (communityApi as any).approveMember(c.id, m.user_id),
                                  `${m.display_name || m.username} approved.`)}>
                                <Check className="w-4 h-4" /> Approve
                              </button>
                              <button type="button" className="communities-secondary-btn communities-btn-small"
                                disabled={memberBusyId === m.user_id}
                                onClick={() => memberAction(c, m.user_id,
                                  () => (communityApi as any).rejectMember(c.id, m.user_id),
                                  'Join request rejected.')}>
                                Reject
                              </button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}
                  {rosterLoading && !rosterData ? (
                    <div className="communities-thread-skeleton" role="status" aria-label="Loading members">
                      <span /><span /><span />
                    </div>
                  ) : rosterError && !rosterData ? (
                    <div className="communities-inline-state" role="alert">
                      <p>Couldn’t load the member list.</p>
                      <button type="button" onClick={() => loadRoster(c.id, memberQuery)}>Try again</button>
                    </div>
                  ) : displayMembers.length === 0 ? (
                    <div className="communities-empty">
                      <Users className="w-7 h-7" />
                      <h2>{memberQuery.trim() ? `No member matches “${memberQuery.trim()}”` : 'No members yet'}</h2>
                      <p>{memberQuery.trim() ? 'Try a different search.' : 'Invite people from About, or link a group.'}</p>
                    </div>
                  ) : (
                    <>
                      {displayOnline.length > 0 && !memberQuery.trim() && (
                        <section aria-labelledby="community-online-title">
                          <div className="communities-section-head">
                            <h2 id="community-online-title">Online now</h2>
                            <span>{displayOnline.length}</span>
                          </div>
                          <ul className="communities-list-card">{displayOnline.slice(0, 10).map(memberRow)}</ul>
                        </section>
                      )}
                      <section aria-labelledby="community-members-title">
                        <div className="communities-section-head">
                          <h2 id="community-members-title">All members</h2>
                          <span>{rosterData ? rosterData.total : displayMembers.length}</span>
                        </div>
                        <ul className="communities-list-card">
                          {(showAllMembers ? displayMembers : displayMembers.slice(0, 50)).map(memberRow)}
                        </ul>
                        {displayMembers.length > 50 && (
                          <button type="button" className="communities-show-all" onClick={() => setShowAllMembers((v) => !v)}>
                            {showAllMembers ? 'Show fewer members' : `Show all ${displayMembers.length} members`}
                          </button>
                        )}
                      </section>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {detailTab === 'about' && (
            <div role="tabpanel" id="community-panel-about" aria-labelledby="community-tab-about" className="communities-detail-body">
              <div className="communities-about-card">
                <h2>About</h2>
                <p>{c.description || 'No description yet.'}</p>
                {(c.category || c.tags.length > 0) && (
                  <div className="communities-hero-meta">{tagPills(c)}</div>
                )}
                {c.rules && (
                  <section aria-labelledby="community-rules-title" className="communities-rules">
                    <h3 id="community-rules-title">Community rules</h3>
                    <p>{c.rules}</p>
                  </section>
                )}
                <dl>
                  <div><dt>Your role</dt><dd>{myRoleLabel || 'Not joined'}</dd></div>
                  <div><dt>Visibility</dt><dd>{c.is_public ? 'Public — anyone signed in can find it in Discover' : 'Private — invite-only, never in Discover'}</dd></div>
                  {c.is_public && (
                    <div><dt>Joining</dt><dd>{c.join_mode === 'approval' ? 'Approval needed — owner or admin approves requests' : 'Anyone signed in can join'}</dd></div>
                  )}
                  <div><dt>Groups</dt><dd>{groupTotal}</dd></div>
                  <div><dt>Members</dt><dd>{membersLabel(c, peopleLabel(st))}</dd></div>
                  {c.created_at && fmtDay(c.created_at) && (
                    <div><dt>Created</dt><dd>{fmtDay(c.created_at)}</dd></div>
                  )}
                </dl>
                <p className="communities-quiet">
                  The member count counts the owner, joined members and linked-group
                  members once each — nobody is double-counted.
                  {isOwner && ' As the owner you cannot leave; transfer ownership in Members or delete the community.'}
                  {c.role === 'linked' && ' You see this through a linked group, so there is no join to undo — leaving that group ends this access.'}
                </p>

                {isOwner && (
                  <section aria-labelledby="community-invite-title" className="communities-invite">
                    <h3 id="community-invite-title"><Link2 className="w-4 h-4" /> Invite link</h3>
                    {inviteLink ? (
                      <>
                        <div className="communities-invite-main">
                          {inviteQr && (
                            <span className="communities-invite-qr">
                              <svg viewBox={`0 0 ${inviteQr.size} ${inviteQr.size}`} role="img"
                                aria-label={`QR code for the ${c.name} invite link`}>
                                <rect width={inviteQr.size} height={inviteQr.size} fill="#ffffff" />
                                <path d={inviteQr.path} fill="#000000" />
                              </svg>
                            </span>
                          )}
                          <div className="communities-invite-text">
                            <p className="communities-invite-url">{inviteLink}</p>
                            <p className="communities-quiet">
                              Anyone with this link can join{c.is_public ? '' : ', even though the community is private'}.
                              {c.invite_expires_at ? ` Expires ${fmtDay(c.invite_expires_at)}.` : ' No expiry.'}
                              {c.invite_max_uses != null
                                ? ` Used ${c.invite_uses ?? 0} of ${c.invite_max_uses} times.`
                                : ' Unlimited uses.'}
                              {' '}The QR code is made on this device.
                            </p>
                            <div className="communities-about-actions">
                              <button type="button" className="communities-secondary-btn"
                                onClick={async () => {
                                  try {
                                    await navigator.clipboard.writeText(inviteLink)
                                    setNotice({ kind: 'status', text: 'Invite link copied.' })
                                  } catch {
                                    setNotice({ kind: 'alert', text: 'Copy failed — long-press the link to copy it.' })
                                  }
                                }}>
                                <Copy className="w-4 h-4" /> Copy link
                              </button>
                              <button type="button" className="communities-secondary-btn"
                                onClick={async () => {
                                  if (navigator.share) {
                                    try {
                                      await navigator.share({ title: `Join ${c.name} on Kronizen`, url: inviteLink })
                                    } catch {}
                                  } else {
                                    try {
                                      await navigator.clipboard.writeText(inviteLink)
                                      setNotice({ kind: 'status', text: 'Invite link copied.' })
                                    } catch {}
                                  }
                                }}>
                                <Share2 className="w-4 h-4" /> Share
                              </button>
                            </div>
                          </div>
                        </div>
                      </>
                    ) : (
                      <p className="communities-quiet">
                        No invite link yet. Create one to invite people{c.is_public ? '' : ' into this private community'}.
                      </p>
                    )}
                    <div className="communities-invite-options">
                      <label className="communities-field">
                        <span>Expires in days <em>optional</em></span>
                        <input type="number" min={1} max={365} inputMode="numeric"
                          value={inviteExpiry} onChange={(e) => setInviteExpiry(e.target.value)}
                          placeholder="Never" aria-label="Invite expiry in days" />
                      </label>
                      <label className="communities-field">
                        <span>Max uses <em>optional</em></span>
                        <input type="number" min={1} max={10000} inputMode="numeric"
                          value={inviteMaxUses} onChange={(e) => setInviteMaxUses(e.target.value)}
                          placeholder="Unlimited" aria-label="Invite maximum uses" />
                      </label>
                    </div>
                    <div className="communities-about-actions">
                      <button type="button" className="communities-primary-btn" disabled={inviteBusy}
                        onClick={() => inviteLink
                          ? setSharedConfirm({ kind: 'regenerateInvite', community: c, busy: false })
                          : manageInvite(c, 'create')}>
                        {inviteBusy ? 'Working…' : inviteLink ? 'Regenerate link' : 'Create invite link'}
                      </button>
                      {inviteLink && (
                        <button type="button" className="communities-danger-outline-btn" disabled={inviteBusy}
                          onClick={(e) => openConfirm({ kind: 'revokeInvite', error: null, busy: false }, e.currentTarget)}>
                          Revoke link
                        </button>
                      )}
                    </div>
                    {inviteLink && (
                      <p className="communities-quiet">Regenerating immediately stops the old link and QR code from working.</p>
                    )}
                  </section>
                )}

                <div className="communities-about-actions">
                  {!hasAccess && c.role !== 'pending' && c.is_public && (
                    <button type="button" className="communities-primary-btn" disabled={membershipBusyId === c.id} onClick={() => joinCommunity(c)}>
                      {membershipBusyId === c.id ? 'Working…' : c.join_mode === 'approval' ? 'Request to join' : 'Join community'}
                    </button>
                  )}
                  {hasAccess && (
                    <button type="button" className="communities-secondary-btn" onClick={() => toggleMute(c)}>
                      {c.muted ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                      {c.muted ? 'Unmute notifications' : 'Mute notifications'}
                    </button>
                  )}
                  {manage && (
                    <button type="button" className="communities-secondary-btn" onClick={(e) => openForm(blankForm('edit', c), e.currentTarget)}>
                      <Pencil className="w-4 h-4" /> Edit community
                    </button>
                  )}
                  {!isOwner && (
                    <button type="button" className="communities-secondary-btn"
                      onClick={(e) => openReport({ targetName: `“${c.name}”`, reason: 'spam', details: '', error: null, busy: false }, e.currentTarget)}>
                      <Flag className="w-4 h-4" /> Report community
                    </button>
                  )}
                  {(c.role === 'member' || c.role === 'admin' || c.role === 'pending') && (
                    <button type="button" className="communities-danger-outline-btn" disabled={membershipBusyId === c.id}
                      onClick={(e) => openConfirm({ kind: 'leave', error: null, busy: false }, e.currentTarget)}>
                      {c.role === 'pending' ? 'Cancel join request' : 'Leave community'}
                    </button>
                  )}
                  {isOwner && (
                    <button type="button" className="communities-danger-outline-btn" onClick={(e) => openConfirm({ kind: 'delete', error: null, busy: false }, e.currentTarget)}>
                      <Trash2 className="w-4 h-4" /> Delete community
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {pickerOpen && (
          <div className="communities-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && pickerBusyId == null) closePicker() }}>
            <div ref={pickerRef} className="communities-dialog" role="dialog" aria-modal="true" aria-labelledby="community-picker-title" tabIndex={-1}>
              <DialogHeader
                titleId="community-picker-title"
                title="Add a group"
                closeLabel="Close group picker"
                closeDisabled={pickerBusyId != null}
                onClose={closePicker}
              />
              <p className="sr-only">Only groups you belong to can be linked.</p>
              <div className="communities-search">
                <Search className="w-5 h-5" aria-hidden="true" />
                <input
                  value={pickerQuery}
                  autoFocus
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Search your groups"
                  aria-label="Search your groups"
                />
                {pickerQuery && (
                  <button type="button" onClick={() => setPickerQuery('')} aria-label="Clear group search">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              {pickerError && <p className="communities-inline-error" role="alert">{pickerError}</p>}
              {linkable.length === 0 ? (
                <p className="communities-quiet">
                  {pickerQuery.trim()
                    ? `No unlinked group matches “${pickerQuery.trim()}”.`
                    : myGroups.length === 0
                      ? 'You are not in any group yet. Create or join a group in Chats first.'
                      : 'All your groups are already linked.'}
                </p>
              ) : (
                <ul className="communities-picker-list">
                  {linkable.map((g: any) => (
                    <li key={g.id}>
                      <button type="button" disabled={pickerBusyId != null} onClick={() => addGroup(g.id)}>
                        {avatar(g.title || 'Group', g.avatar_url, 'sm')}
                        <span className="communities-row-text">
                          <span className="communities-member-name">{g.title || 'Group'}</span>
                          <span className="communities-row-meta">{plural(g.members?.length ?? 0, 'member')}</span>
                        </span>
                        <span>{pickerBusyId === g.id ? 'Adding…' : 'Add'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
        {formDialog}
        {confirmDialog}
        {sharedConfirmDialog}
        {reportDialog}
      </section>
    )
  }

  /* ═══════════ LIST ═══════════ */
  const communityCard = (c: CommunityEx) => {
    const st = communityStats(c, convById)
    const role = communityRole(c, user?.id)
    return (
      <li key={c.id}>
        <LongPressable
          onLongPress={() => { openCommunity(c); requestAnimationFrame(() => setDetailTab('groups')) }}
          onSwipeRight={() => openCommunity(c)}
          onSwipeLeft={() => { openCommunity(c); requestAnimationFrame(() => setDetailTab('groups')) }}
        >
        <button
          type="button"
          className="communities-card"
          data-community-open={c.id}
          aria-label={`Open ${c.name}`}
          onClick={() => openCommunity(c)}
        >
          {communityAvatar(c, 'lg', `community-avatar-${c.id}`)}
          <span className="communities-card-text">
            <span className="communities-card-title">
              <span>{c.name}</span>
              <span className="communities-pill">{roleLabel(c, user?.id) || (role === 'owner' ? 'Owner' : 'Member')}</span>
              <span className="communities-pill communities-pill-quiet">{c.is_public ? 'Public' : 'Private'}</span>
              {c.pending_count > 0 && (
                <span className="communities-pill">{c.pending_count} request{c.pending_count === 1 ? '' : 's'}</span>
              )}
            </span>
            {(c.category || c.tags.length > 0) && (
              <span className="communities-card-tags">{tagPills(c)}</span>
            )}
            <span className="communities-card-desc">{c.description || 'No description yet.'}</span>
            <span className="communities-card-meta">
              {st.knownMembers.length > 0 && memberCluster(st.knownMembers)}
              <span>
                {plural(c.group_count ?? st.groups, 'group')} · {membersLabel(c, peopleLabel(st))}
                {st.knownOnline > 0 && <> · {plural(st.knownOnline, 'member')} online</>}
                {st.lastActivityAt && <> · {fmtDay(st.lastActivityAt)}</>}
              </span>
            </span>
          </span>
          <ChevronRight className="w-5 h-5 communities-chevron" aria-hidden="true" />
        </button>
        </LongPressable>
      </li>
    )
  }

  const section = (title: string, rows: CommunityEx[]) =>
    rows.length > 0 && (
      <section key={title} aria-label={title}>
        <div className="communities-section-head">
          <h2>{title}</h2>
          <span>{rows.length}</span>
        </div>
        <ul className="communities-card-list">{rows.map(communityCard)}</ul>
      </section>
    )

  const discoverCard = (c: CommunityEx) => {
    const label = roleLabel(c, user?.id)
    const busy = membershipBusyId === c.id
    return (
      <li key={c.id}>
        <button
          type="button"
          className="communities-card"
          data-community-open={c.id}
          aria-label={`Open ${c.name}`}
          onClick={() => openCommunity(c)}
        >
          {communityAvatar(c, 'lg', `community-avatar-${c.id}`)}
          <span className="communities-card-text">
            <span className="communities-card-title">
              <span>{c.name}</span>
              <span className="communities-pill communities-pill-quiet">Public</span>
              {c.join_mode === 'approval' && <span className="communities-pill communities-pill-quiet">Approval</span>}
              {label && <span className="communities-pill">{label}</span>}
            </span>
            {(c.category || c.tags.length > 0) && (
              <span className="communities-card-tags">{tagPills(c)}</span>
            )}
            <span className="communities-card-desc">{c.description || 'No description yet.'}</span>
            <span className="communities-card-meta">
              <span>
                {plural(c.group_count ?? c.groups.length, 'group')} · {membersLabel(c, 'Members')}
              </span>
            </span>
          </span>
          <ChevronRight className="w-5 h-5 communities-chevron" aria-hidden="true" />
        </button>
        <div className="communities-about-actions">
          {c.role === 'member' || c.role === 'admin' ? (
            <>
              <span className="communities-pill" role="status">{c.role === 'admin' ? 'Admin' : 'Joined'}</span>
              <button type="button" className="communities-secondary-btn" disabled={busy} onClick={() => setSharedConfirm({ kind: 'discoverLeave', community: c, busy: false })}>
                {busy ? 'Leaving…' : 'Leave'}
              </button>
            </>
          ) : c.role === 'pending' ? (
            <>
              <span className="communities-pill" role="status">Request sent</span>
              <button type="button" className="communities-secondary-btn" disabled={busy} onClick={() => setSharedConfirm({ kind: 'discoverLeave', community: c, busy: false })}>
                {busy ? 'Working…' : 'Cancel request'}
              </button>
            </>
          ) : c.role === 'owner' || communityRole(c, user?.id) === 'owner' ? (
            <span className="communities-quiet">You own this community.</span>
          ) : (
            <button type="button" className="communities-primary-btn" disabled={busy} onClick={() => joinCommunity(c)}>
              {busy ? 'Working…' : c.join_mode === 'approval' ? `Request to join ${c.name}` : `Join ${c.name}`}
            </button>
          )}
        </div>
      </li>
    )
  }

  const discoverBody = (
    <div className="communities-sections">
      <p className="communities-quiet">
        Public communities anyone signed in can find. Private communities never appear here —
        they are invite-only. Announcements open after you join.
      </p>
      <div className="communities-discover-controls">
        <div className="communities-chip-row" role="group" aria-label="Filter by category">
          <button type="button" aria-pressed={discoverCategory === ''}
            className={discoverCategory === '' ? 'communities-chip communities-chip-active' : 'communities-chip'}
            onClick={() => setDiscoverCategory('')}>
            All
          </button>
          {COMMUNITY_CATEGORIES.map((cat) => (
            <button key={cat} type="button" aria-pressed={discoverCategory === cat}
              className={discoverCategory === cat ? 'communities-chip communities-chip-active' : 'communities-chip'}
              onClick={() => setDiscoverCategory(discoverCategory === cat ? '' : cat)}>
              {cat}
            </button>
          ))}
        </div>
        <div className="communities-segmented communities-sort" role="group" aria-label="Sort public communities">
          <button type="button" aria-pressed={discoverSort === 'newest'}
            className={discoverSort === 'newest' ? 'communities-segment communities-segment-active' : 'communities-segment'}
            onClick={() => setDiscoverSort('newest')}>
            Newest
          </button>
          <button type="button" aria-pressed={discoverSort === 'members'}
            className={discoverSort === 'members' ? 'communities-segment communities-segment-active' : 'communities-segment'}
            onClick={() => setDiscoverSort('members')}>
            Most members
          </button>
        </div>
      </div>
      <div className="communities-invite-entry">
        <label htmlFor="community-invite-code">Have an invite link or code?</label>
        <div className="communities-invite-entry-row">
          <input
            id="community-invite-code"
            value={inviteEntry}
            onChange={(e) => setInviteEntry(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); joinWithInvite() } }}
            placeholder="Paste invite link or code"
            aria-label="Invite link or code"
          />
          <button type="button" className="communities-primary-btn"
            disabled={inviteEntryBusy || !inviteEntry.trim()} onClick={joinWithInvite}>
            {inviteEntryBusy ? 'Joining…' : 'Join with invite'}
          </button>
        </div>
      </div>
      {discoverError && discoverLists.length > 0 && (
        <p className="communities-notice communities-notice-alert" role="alert">
          <span>Couldn’t refresh Discover. Showing the last loaded list.</span>
          <button type="button" onClick={() => loadDiscover(query, discoverCategory, discoverSort)}>Try again</button>
        </p>
      )}
      {discoverLoading && discoverLists.length === 0 ? (
        <div className="communities-skeleton" role="status" aria-label="Loading public communities">
          {[0, 1, 2].map((i) => (
            <div key={i}><span /><p><i /><i /></p></div>
          ))}
        </div>
      ) : discoverError && discoverLists.length === 0 ? (
        <div className="communities-empty" role="alert">
          <Search className="w-7 h-7" />
          <h2>Couldn’t load Discover</h2>
          <p>Check your connection and try again.</p>
          <button type="button" className="communities-primary-btn" onClick={() => loadDiscover(query, discoverCategory, discoverSort)}>Try again</button>
        </div>
      ) : discoverLists.length === 0 ? (
        <div className="communities-empty">
          <Users className="w-7 h-7" />
          <h2>{query.trim() || discoverCategory ? 'No public community matches' : 'No public communities yet'}</h2>
          <p>{query.trim() || discoverCategory ? 'Try a different search or category.' : 'When someone makes a community public, it will appear here. You can also create the first one, or join a private community with an invite above.'}</p>
          {!query.trim() && !discoverCategory && (
            <button type="button" className="communities-primary-btn"
              onClick={(e) => openForm({ ...blankForm('create'), isPublic: true }, e.currentTarget)}>
              Create a public community
            </button>
          )}
        </div>
      ) : (
        <section aria-label="Public communities">
          <div className="communities-section-head">
            <h2>Public communities</h2>
            <span>{discoverLists.length}</span>
          </div>
          <ul className="communities-card-list">{discoverLists.map(discoverCard)}</ul>
        </section>
      )}
    </div>
  )

  return (
    <section className="communities-panel kz29-panel" aria-label="Communities">
      <PanelHeader
        title="Communities"
        description="Groups you own or belong to, with announcements in one place"
        actions={<>
        <button
          type="button"
          className="communities-create-btn"
          onClick={(e) => openForm(blankForm('create'), e.currentTarget)}
        >
          <Plus className="w-5 h-5" /> Create
        </button>
        <CloseButton label="Close communities" onClick={onClose} />
        </>}
      />

      <div className="communities-controls">
        <div className="communities-search">
          <Search className="w-5 h-5" aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={filter === 'discover' ? 'Search public communities' : 'Search communities and groups'}
            aria-label={filter === 'discover' ? 'Search public communities' : 'Search communities and groups'}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear search">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="communities-segmented" role="group" aria-label="Filter communities" {...swipeTabHandlers(['all', 'owned', 'joined', 'discover'].indexOf(filter), 4, (i) => setFilter((['all', 'owned', 'joined', 'discover'] as (CommunityFilter | 'discover')[])[i]))}>
          {([
            ['all', 'All', lists.length],
            ['owned', 'Owned by you', ownedCount],
            ['joined', 'You’re in', joinedCount],
            ['discover', 'Discover', 0],
          ] as [CommunityFilter | 'discover', string, number][]).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              className={filter === id ? 'communities-segment communities-segment-active' : 'communities-segment'}
              onClick={() => setFilter(id)}
            >
              {label}{count > 0 && <span>{count}</span>}
            </button>
          ))}
        </div>
      </div>

      {noticeBar}
      {refreshError && lists.length > 0 && (
        <p className="communities-notice communities-notice-alert" role="alert">
          <span>Couldn’t refresh communities. Showing the last loaded list.</span>
          <button type="button" onClick={load}>Try again</button>
        </p>
      )}

      <div className="communities-scroll" aria-busy={(loading && lists.length === 0) || (filter === 'discover' && discoverLoading)}>
        {filter === 'discover' ? (
          discoverBody
        ) : loading && lists.length === 0 ? (
          <div className="communities-skeleton" role="status" aria-label="Loading communities">
            {[0, 1, 2].map((i) => (
              <div key={i}><span /><p><i /><i /></p></div>
            ))}
          </div>
        ) : loadError && lists.length === 0 ? (
          <div className="communities-empty" role="alert">
            <Search className="w-7 h-7" />
            <h2>Couldn’t load communities</h2>
            <p>Check your connection and try again — nothing was lost.</p>
            <button type="button" className="communities-primary-btn" onClick={load}>Try again</button>
          </div>
        ) : lists.length === 0 ? (
          <div className="communities-empty">
            <Users className="w-7 h-7" />
            <h2>No communities yet</h2>
            <p>Create one and link your groups, join a public community from Discover, or you’ll see a community here when you belong to one of its groups.</p>
            <button
              type="button"
              className="communities-primary-btn"
              onClick={(e) => openForm(blankForm('create'), e.currentTarget)}
            >
              Create a community
            </button>
          </div>
        ) : sections.total === 0 ? (
          <div className="communities-empty">
            <Search className="w-7 h-7" />
            <h2>
              {query.trim()
                ? `Nothing matches “${query.trim()}”`
                : filter === 'owned'
                  ? 'You own no communities yet'
                  : 'You are not in any community yet'}
            </h2>
            <p>
              {query.trim()
                ? 'Try a different search, or create this community yourself.'
                : filter === 'owned'
                  ? 'Communities you create will live here.'
                  : 'Communities appear here when you join one from Discover or belong to one of their linked groups.'}
            </p>
            <button
              type="button"
              className="communities-primary-btn"
              onClick={(e) => openForm({ ...blankForm('create'), name: query.trim().slice(0, 100) }, e.currentTarget)}
            >
              {query.trim() ? `Create “${query.trim().slice(0, 24)}”` : 'Create a community'}
            </button>
          </div>
        ) : (
          <div className="communities-sections">
            {query.trim() && (
              <p className="communities-result-count" role="status">
                {plural(sections.total, 'community', 'communities')} matching “{query.trim()}”
              </p>
            )}
            {section('Owned by you', sections.owned as CommunityEx[])}
            {section('You’re in', sections.joined as CommunityEx[])}
          </div>
        )}
      </div>
      {formDialog}
      {sharedConfirmDialog}
    </section>
  )
}
