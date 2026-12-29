import { useEffect, useMemo, useRef, useState } from 'react'
import { handleMenuKeyDown } from '../utils/menuKeyboard'
import { swipeTabHandlers } from '../utils/motion'
import { LongPressable } from './LongPressable'
import { useProfileViewStore } from '../store/profileView'
import type { CSSProperties } from 'react'
import {
  BarChart3,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  Forward,
  ImagePlus,
  Copy,
  Link2,
  MoreVertical,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  SmilePlus,
  Trash2,
  X,
} from 'lucide-react'
import { PollCard } from './PollPanel'
import { PanelHeader, BackButton, CloseButton, DialogHeader } from './PanelHeader'
import { channelApi, convApi, uploadApi, usersApi } from '../services/api'
import wsService from '../services/websocket'
import { useAuthStore } from '../store/auth'
import { getPanelCache, setPanelCache } from '../utils/panelCache'
import { useToastStore } from '../store/toast'
import { useFocusTrap } from '../hooks/useDismiss'
import { compact, compactPlural } from '../utils/format'
import {
  CHANNEL_CATEGORIES,
  CHANNEL_DESC_MAX,
  CHANNEL_NAME_MAX,
  CHANNEL_POST_MAX,
  canPostToChannel,
  categoryLabel,
  channelDayLabel,
  channelRole,
  extractChannelMedia,
  groupChannels,
  normalizeChannel,
  normalizeChannels,
  postHasMedia,
  postImages,
  postText,
  postVideos,
  summarizeReactions,
  validateChannelForm,
  validatePollForm,
  type Channel,
  type ChannelTab,
} from '../utils/channels'

/**
 * Channels — Phase 10 premium redesign, Phase 23 section upgrade,
 * Phase 23.1 WhatsApp-channel appearance (Krishna's screenshot):
 * avatar/name/followers header, wallpaper post stream, wide bubbles
 * with time inside, reaction + real-forward pills overlapping the
 * bubble edge, date pills, scroll-to-latest button.
 *
 * Backend truth: public discovery list with real follower/post counts;
 * owner/admins post and create polls; owner/admins/followers read,
 * react, and vote. Posts can be edited (labelled) and pinned; unread
 * counts track new posts since last visit; share links open the
 * channel; new posts notify unmuted followers (mute is server-side,
 * Phase 17). No views, comments, verified badges, or trending ranking
 * exist, so none are presented.
 */

/** Channel row plus the server-side mute flag (Phase 17). */
type ChannelWithMute = Channel & { muted: boolean }

const REACT_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏']
const CHANNEL_ICONS = ['📢', '🚀', '⭐', '🌿', '🎮', '💻', '🎨', '🤖', '🎵', '📚', '🎬', '💼']
/* Calm identity swatches. Legacy avatar_theme (av-0..7) and cover_theme
   (art-0..7 / old photo-theme ids) map onto these muted tones instead of
   saturated gradients or stock photos. */
const SWATCHES = [
  { id: 'av-0', name: 'Slate blue', color: '#46536e' },
  { id: 'av-1', name: 'Muted plum', color: '#5d4a63' },
  { id: 'av-2', name: 'Steel teal', color: '#3f5f66' },
  { id: 'av-3', name: 'Clay', color: '#6e4f4a' },
  { id: 'av-4', name: 'Sage', color: '#4a5d50' },
  { id: 'av-5', name: 'Dusty violet', color: '#554e6e' },
  { id: 'av-6', name: 'Deep sky', color: '#42566e' },
  { id: 'av-7', name: 'Warm bronze', color: '#6e5c42' },
]

const TABS: { id: ChannelTab; label: string }[] = [
  { id: 'discover', label: 'Discover' },
  { id: 'following', label: 'Following' },
  { id: 'yours', label: 'Your channels' },
]

type DetailTab = 'posts' | 'media' | 'about'
const DETAIL_TABS: { id: DetailTab; label: string }[] = [
  { id: 'posts', label: 'Posts' },
  { id: 'media', label: 'Media' },
  { id: 'about', label: 'About' },
]

interface FormState {
  mode: 'create' | 'edit'
  id?: number
  name: string
  desc: string
  icon: string
  category: string
  avatar_url: string
  cover_url: string
  cover_theme: string
  avatar_theme: string
  error: string | null
  busy: boolean
}

interface ConfirmState {
  kind: 'deleteChannel' | 'deletePost' | 'deletePoll' | 'closePoll' | 'unfollow' | 'removeAdmin'
  postId?: number
  pollId?: number
  adminId?: number
  adminName?: string
  error: string | null
  busy: boolean
}

const errorText = (e: any, fallback: string) =>
  e?.response?.data?.message || e?.response?.data?.detail || fallback

const swatchColor = (theme: string | null, id: number): string => {
  const found = SWATCHES.find((s) => s.id === theme)
  if (found) return found.color
  return SWATCHES[Math.abs(id) % SWATCHES.length].color
}

const asDate = (iso?: string | null) => {
  if (!iso) return null
  const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`
  const d = new Date(normalized)
  return isNaN(d.getTime()) ? null : d
}
const fmtDate = (iso?: string | null) => {
  const d = asDate(iso)
  return d ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''
}
const fmtTime = (iso?: string | null) => {
  const d = asDate(iso)
  return d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''
}
const fmtDay = (iso?: string | null) => {
  const d = asDate(iso)
  return d
    ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
    : 'Updates'
}

/* Phase 42.1/46: shared panel cache survives unmount and is prefilled on
   idle after chat load — first open and reopening show the last
   channels/tab counts instantly, refetch is silent behind them. */
type ChannelsCache = { channels: ChannelWithMute[] }

export function ChannelsPanel({ onClose }: { onClose: () => void }) {
  const openProfile = useProfileViewStore((s) => s.openProfile)
  const { user } = useAuthStore()
  const cached = getPanelCache<ChannelsCache>('channels', user?.id ?? null)
  const [channels, setChannels] = useState<ChannelWithMute[]>(() => cached?.channels ?? [])
  const [loading, setLoading] = useState(() => !cached)
  const [loadError, setLoadError] = useState(false)
  const [refreshError, setRefreshError] = useState(false)
  const [tab, setTab] = useState<ChannelTab>('discover')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [sortAz, setSortAz] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('posts')
  const [posts, setPosts] = useState<any[]>([])
  const [polls, setPolls] = useState<any[]>([])
  const [feedLoading, setFeedLoading] = useState(false)
  const [feedError, setFeedError] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [reactFor, setReactFor] = useState<number | null>(null)
  const [busyMuteId, setBusyMuteId] = useState<number | null>(null)
  const toast = useToastStore((st) => st.push)
  const [notice, setNotice] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [pollForm, setPollForm] = useState<null | { question: string; options: string[]; error: string | null; busy: boolean }>(null)
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null)
  const [busyFollowId, setBusyFollowId] = useState<number | null>(null)
  const [postQuery, setPostQuery] = useState('')
  const [editingPost, setEditingPost] = useState<null | { id: number; text: string; busy: boolean; error: string | null }>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [shareQr, setShareQr] = useState<{ size: number; path: string } | null>(null)
  const [admins, setAdmins] = useState<any[] | null>(null)
  const [insights, setInsights] = useState<any | null>(null)
  const [adminQuery, setAdminQuery] = useState('')
  const [adminResults, setAdminResults] = useState<any[]>([])
  const [adminBusy, setAdminBusy] = useState(false)
  const [uploadingImage, setUploadingImage] = useState<'avatar' | 'cover' | null>(null)
  /* Phase 23.1: post chevron menu, forward picker, jump-to-latest. */
  const [postMenuFor, setPostMenuFor] = useState<number | null>(null)
  const [forwardFor, setForwardFor] = useState<any | null>(null)
  const [forwardChats, setForwardChats] = useState<any[]>([])
  const [forwardLoading, setForwardLoading] = useState(false)
  const [forwardSelected, setForwardSelected] = useState<number[]>([])
  const [forwardBusy, setForwardBusy] = useState(false)
  const [forwardError, setForwardError] = useState<string | null>(null)
  const [showJump, setShowJump] = useState(false)

  const loadSeq = useRef(0)
  const feedSeq = useRef(0)
  const openerIdRef = useRef<number | null>(null)
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)
  const formRef = useRef<HTMLDivElement | null>(null)
  const pollRef = useRef<HTMLDivElement | null>(null)
  const confirmRef = useRef<HTMLDivElement | null>(null)
  const shareRef = useRef<HTMLDivElement | null>(null)
  const shareOpenerRef = useRef<HTMLElement | null>(null)
  const openIdRef = useRef<number | null>(null)
  const formOpenerRef = useRef<HTMLElement | null>(null)
  const pollOpenerRef = useRef<HTMLElement | null>(null)
  const confirmOpenerRef = useRef<HTMLElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const avatarFileRef = useRef<HTMLInputElement | null>(null)
  const coverFileRef = useRef<HTMLInputElement | null>(null)
  const forwardRef = useRef<HTMLDivElement | null>(null)
  const forwardOpenerRef = useRef<HTMLElement | null>(null)
  const postMenuBtnRef = useRef<HTMLButtonElement | null>(null)
  const detailScrollRef = useRef<HTMLDivElement | null>(null)
  const pendingBottomRef = useRef(false)
  useFocusTrap(formRef, !!form)
  useFocusTrap(pollRef, !!pollForm)
  useFocusTrap(confirmRef, !!confirmState)
  useFocusTrap(shareRef, shareOpen)
  useFocusTrap(forwardRef, !!forwardFor)

  const restoreFocus = (opener: HTMLElement | null) => {
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    })
  }

  const load = async (refresh = false) => {
    const seq = ++loadSeq.current
    if (!refresh && !getPanelCache('channels', user?.id ?? null)) setLoading(true)
    try {
      const r = await channelApi.list()
      if (seq !== loadSeq.current) return
      if (r?.success) {
        // channel.muted comes from the API (server-side, syncs devices);
        // normalizeChannel does not carry it, so merge it back by id.
        const mutedById = new Map<number, boolean>(
          (Array.isArray(r.data) ? r.data : []).map((row: any) => [Number(row?.id), row?.muted === true]),
        )
        const rows = normalizeChannels(r.data).map((c) => ({ ...c, muted: mutedById.get(c.id) === true }))
        setPanelCache<ChannelsCache>('channels', user?.id ?? null, { channels: rows })
        setChannels(rows)
        /* Share-link landing (Phase 23): /channel/:id stashes the id,
           we open it once the list (and its real role flags) loads. */
        try {
          const pending = Number(localStorage.getItem('kb_open_channel'))
          if (pending) {
            localStorage.removeItem('kb_open_channel')
            const target = rows.find((c) => c.id === pending)
            if (target && (canPostToChannel(target) || target.followed)) {
              openerIdRef.current = target.id
              pendingBottomRef.current = true
              setOpenId(target.id)
              setDetailTab('posts')
              void loadFeed(target.id)
              void channelApi.markRead?.(target.id)?.catch?.(() => {})
            }
          }
        } catch {}
        setLoadError(false)
        setRefreshError(false)
      } else if (refresh) setRefreshError(true)
      else setLoadError(true)
    } catch {
      if (seq !== loadSeq.current) return
      if (refresh) setRefreshError(true)
      else setLoadError(true)
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }
  useEffect(() => {
    if (getPanelCache('channels', user?.id ?? null))
      setPanelCache<ChannelsCache>('channels', user?.id ?? null, { channels })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels])
  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openChannel = channels.find((c) => c.id === openId) || null
  const groups = useMemo(
    () => groupChannels(channels, query, category, sortAz),
    [channels, query, category, sortAz],
  )
  const searching = query.trim().length > 0 || category !== null

  const upsert = (raw: any): ChannelWithMute | null => {
    const base = normalizeChannel(raw)
    if (!base) return null
    const existing = channels.find((x) => x.id === base.id)
    const c: ChannelWithMute = {
      ...base,
      muted: typeof raw?.muted === 'boolean' ? raw.muted : existing?.muted ?? false,
    }
    setChannels((list) => {
      const i = list.findIndex((x) => x.id === c.id)
      if (i < 0) return [c, ...list]
      const next = [...list]
      next[i] = typeof raw?.muted === 'boolean' ? c : { ...c, muted: list[i].muted }
      return next
    })
    return c
  }

  const loadFeed = async (id: number) => {
    const seq = ++feedSeq.current
    setFeedLoading(true)
    setFeedError(false)
    try {
      const [pr, pl] = await Promise.all([
        channelApi.posts(id),
        channelApi.polls(id).catch(() => null),
      ])
      if (seq !== feedSeq.current) return
      if (pr?.success) setPosts(Array.isArray(pr.data) ? pr.data : [])
      else setFeedError(true)
      if (pl?.success) setPolls(Array.isArray(pl.data) ? pl.data : [])
    } catch {
      if (seq === feedSeq.current) setFeedError(true)
    } finally {
      if (seq === feedSeq.current) setFeedLoading(false)
    }
  }

  const open = (c: Channel) => {
    if (!canPostToChannel(c) && !c.followed) return
    openerIdRef.current = c.id
    setOpenId(c.id)
    setDetailTab('posts')
    setMenuOpen(false)
    setReactFor(null)
    setPostMenuFor(null)
    setForwardFor(null)
    setShowJump(false)
    pendingBottomRef.current = true
    setPosts([])
    setPolls([])
    setPostQuery('')
    setEditingPost(null)
    setAdmins(null)
    setInsights(null)
    setAdminQuery('')
    setAdminResults([])
    if (c.unread_count > 0) {
      setChannels((list) => list.map((x) => (x.id === c.id ? { ...x, unread_count: 0 } : x)))
    }
    void channelApi.markRead?.(c.id)?.catch?.(() => {})
    void loadFeed(c.id)
  }

  const backToList = () => {
    setOpenId(null)
    setShareOpen(false)
    setForwardFor(null)
    setPostMenuFor(null)
    setShowJump(false)
    pendingBottomRef.current = false
    setEditingPost(null)
    setPosts([])
    setPolls([])
    setDraft('')
    setReactFor(null)
    setMenuOpen(false)
    const opener = openerIdRef.current
    requestAnimationFrame(() => {
      if (opener != null) {
        document
          .querySelector<HTMLElement>(`[data-channel-open="${opener}"]`)
          ?.focus({ preventScroll: true })
      }
    })
  }

  /* Escape closes only the topmost layer, then detail, never the panel. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirmState) {
        if (confirmState.busy) return
        e.preventDefault(); e.stopPropagation()
        setConfirmState(null); restoreFocus(confirmOpenerRef.current)
      } else if (form) {
        if (form.busy) return
        e.preventDefault(); e.stopPropagation()
        setForm(null); restoreFocus(formOpenerRef.current)
      } else if (pollForm) {
        if (pollForm.busy) return
        e.preventDefault(); e.stopPropagation()
        setPollForm(null); restoreFocus(pollOpenerRef.current)
      } else if (shareOpen) {
        e.preventDefault(); e.stopPropagation()
        setShareOpen(false); restoreFocus(shareOpenerRef.current)
      } else if (forwardFor) {
        if (forwardBusy) return
        e.preventDefault(); e.stopPropagation()
        setForwardFor(null); restoreFocus(forwardOpenerRef.current)
      } else if (editingPost) {
        if (editingPost.busy) return
        e.preventDefault(); e.stopPropagation()
        setEditingPost(null)
      } else if (menuOpen) {
        e.preventDefault(); e.stopPropagation()
        setMenuOpen(false); restoreFocus(menuBtnRef.current)
      } else if (postMenuFor != null) {
        e.preventDefault(); e.stopPropagation()
        setPostMenuFor(null); restoreFocus(postMenuBtnRef.current)
      } else if (reactFor != null) {
        e.preventDefault(); e.stopPropagation()
        setReactFor(null)
      } else if (openId != null) {
        e.preventDefault(); e.stopPropagation()
        backToList()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmState, form, pollForm, menuOpen, reactFor, openId, shareOpen, editingPost, forwardFor, forwardBusy, postMenuFor])

  const toggleMute = async (id: number) => {
    const channel = channels.find((c) => c.id === id)
    if (!channel || busyMuteId != null) return
    const nowMuted = !channel.muted
    setBusyMuteId(id)
    // Optimistic: flip now, roll back if the server refuses.
    setChannels((list) => list.map((c) => (c.id === id ? { ...c, muted: nowMuted } : c)))
    try {
      const r: any = await channelApi.mute(id, nowMuted)
      if (r && r.success === false) throw new Error(r.message || 'mute failed')
      const savedMuted = typeof r?.data?.muted === 'boolean' ? r.data.muted : nowMuted
      setChannels((list) => list.map((c) => (c.id === id ? { ...c, muted: savedMuted } : c)))
      toast(
        savedMuted
          ? 'Muted — no notifications for new posts. Syncs across your devices.'
          : 'Unmuted — you will be notified about new posts.',
        'success',
      )
    } catch {
      setChannels((list) => list.map((c) => (c.id === id ? { ...c, muted: !nowMuted } : c)))
      toast('Could not change mute. It has been put back.', 'error')
    } finally {
      setBusyMuteId(null)
    }
  }

  const follow = async (c: Channel) => {
    if (busyFollowId != null) return
    setBusyFollowId(c.id)
    try {
      const r = await channelApi.follow(c.id)
      if (r?.success) {
        const saved = upsert(r.data)
        setNotice({ kind: 'status', text: `Following ${c.name}.` })
        if (saved) open(saved)
      } else setNotice({ kind: 'alert', text: r?.message || 'Could not follow this channel.' })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not follow this channel.') })
    } finally {
      setBusyFollowId(null)
    }
  }

  const openForm = (next: FormState, opener: HTMLElement | null) => {
    formOpenerRef.current = opener
    setMenuOpen(false)
    setForm(next)
  }
  const blankForm = (name = ''): FormState => ({
    mode: 'create', name, desc: '', icon: '', category: '',
    avatar_url: '', cover_url: '', cover_theme: '', avatar_theme: '',
    error: null, busy: false,
  })
  const editForm = (c: Channel): FormState => ({
    mode: 'edit', id: c.id, name: c.name, desc: c.description || '',
    icon: c.icon || '', category: c.category || '',
    avatar_url: c.avatar_url || '', cover_url: c.cover_url || '',
    cover_theme: c.cover_theme || '', avatar_theme: c.avatar_theme || '',
    error: null, busy: false,
  })

  const submitForm = async () => {
    if (!form || form.busy) return
    const invalid = validateChannelForm(form.name, form.desc)
    if (invalid) {
      setForm({ ...form, error: invalid })
      return
    }
    const payload = {
      name: form.name.trim(),
      description: form.desc.trim() ? form.desc.trim() : null,
      icon: form.icon.trim() ? form.icon.trim() : null,
      cover_theme: form.cover_theme.trim() ? form.cover_theme.trim() : null,
      avatar_url: form.avatar_url.trim() ? form.avatar_url.trim() : null,
      cover_url: form.cover_url.trim() ? form.cover_url.trim() : null,
      category: form.category.trim() ? form.category.trim() : null,
      avatar_theme: form.avatar_theme.trim() ? form.avatar_theme.trim() : null,
    }
    setForm({ ...form, busy: true, error: null })
    try {
      const r = form.mode === 'create'
        ? await channelApi.create({ ...payload, description: payload.description ?? undefined, icon: payload.icon ?? undefined, cover_theme: payload.cover_theme ?? undefined, avatar_url: payload.avatar_url ?? undefined, cover_url: payload.cover_url ?? undefined, category: payload.category ?? undefined, avatar_theme: payload.avatar_theme ?? undefined })
        : await channelApi.update(form.id!, payload)
      if (r?.success && r.data) {
        const saved = upsert(r.data)
        setForm(null)
        if (form.mode === 'create' && saved) {
          setNotice({ kind: 'status', text: 'Channel created.' })
          open(saved)
        } else {
          setNotice({ kind: 'status', text: 'Channel updated.' })
          restoreFocus(formOpenerRef.current)
        }
      } else {
        setForm((f) => (f ? { ...f, busy: false, error: r?.message || 'Could not save this channel.' } : f))
      }
    } catch (e: any) {
      setForm((f) => (f ? { ...f, busy: false, error: errorText(e, 'Could not save this channel.') } : f))
    }
  }

  const openConfirm = (next: ConfirmState, opener: HTMLElement | null) => {
    confirmOpenerRef.current = opener
    setMenuOpen(false)
    setConfirmState(next)
  }

  const runConfirm = async () => {
    if (!confirmState || confirmState.busy || !openChannel) return
    const { kind, postId, pollId } = confirmState
    setConfirmState({ ...confirmState, busy: true, error: null })
    try {
      if (kind === 'deleteChannel') {
        const r = await channelApi.remove(openChannel.id)
        if (r && r.success === false) throw new Error(r.message || 'Failed')
        setChannels((list) => list.filter((x) => x.id !== openChannel.id))
        setConfirmState(null)
        setOpenId(null); setPosts([]); setPolls([])
        setTab('yours')
        setNotice({ kind: 'status', text: 'Channel deleted.' })
      } else if (kind === 'unfollow') {
        const r = await channelApi.unfollow(openChannel.id)
        if (r?.success) upsert(r.data)
        setConfirmState(null)
        setOpenId(null); setPosts([]); setPolls([])
        setNotice({ kind: 'status', text: `Unfollowed ${openChannel.name}.` })
      } else if (kind === 'deletePost' && postId != null) {
        const r = await channelApi.deletePost(openChannel.id, postId)
        if (r && r.success === false) throw new Error(r.message || 'Failed')
        setPosts((list) => list.filter((x: any) => x.id !== postId))
        setChannels((list) => list.map((x) => x.id === openChannel.id ? { ...x, post_count: Math.max(0, x.post_count - 1) } : x))
        setConfirmState(null); restoreFocus(confirmOpenerRef.current)
      } else if (kind === 'deletePoll' && pollId != null) {
        const r = await channelApi.deletePoll(openChannel.id, pollId)
        if (r && r.success === false) throw new Error(r.message || 'Failed')
        setPolls((list) => list.filter((x: any) => x.id !== pollId))
        setConfirmState(null); restoreFocus(confirmOpenerRef.current)
      } else if (kind === 'removeAdmin' && confirmState.adminId != null) {
        const r = await channelApi.removeAdmin(openChannel.id, confirmState.adminId)
        if (r && r.success === false) throw new Error(r.message || 'Failed')
        setAdmins((list) => (list || []).filter((a: any) => a.user_id !== confirmState.adminId))
        setChannels((list) => list.map((x) => x.id === openChannel.id ? { ...x, admin_count: Math.max(0, x.admin_count - 1) } : x))
        setConfirmState(null); restoreFocus(confirmOpenerRef.current)
      } else if (kind === 'closePoll' && pollId != null) {
        const r = await channelApi.closePoll(openChannel.id, pollId)
        if (r?.success && r.data) setPolls((list) => list.map((x: any) => (x.id === pollId ? r.data : x)))
        setConfirmState(null); restoreFocus(confirmOpenerRef.current)
      }
    } catch (e: any) {
      setConfirmState((s) => (s ? { ...s, busy: false, error: errorText(e, 'That did not work. Try again.') } : s))
    }
  }

  const post = async (contentOverride?: string) => {
    if (!openChannel || !canPostToChannel(openChannel) || sending) return
    const content = (contentOverride ?? draft).trim()
    if (!content) return
    setSending(true)
    try {
      const r = await channelApi.post(openChannel.id, content.slice(0, CHANNEL_POST_MAX))
      if (r?.success && r.data) {
        setPosts((list) => [...list, r.data])
        setDraft('')
        setChannels((list) => list.map((x) => x.id === openChannel.id ? { ...x, post_count: x.post_count + 1 } : x))
      } else setNotice({ kind: 'alert', text: r?.message || 'Could not post.' })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not post.') })
    } finally {
      setSending(false)
    }
  }

  const MAX_UPLOAD_BYTES = 15 * 1024 * 1024
  const handleFile = async (f: File | undefined) => {
    if (!f || !openChannel || uploading) return
    if (f.size > MAX_UPLOAD_BYTES) {
      setNotice({ kind: 'alert', text: `File too large (${(f.size / 1048576).toFixed(1)}MB) — max 15MB.` })
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    setUploading(true)
    try {
      const r: any = await uploadApi.upload(f)
      const url = r?.data?.cloudinary_url || r?.data?.url
      if (!url) {
        setNotice({ kind: 'alert', text: 'Upload unavailable — try again.' })
        return
      }
      const caption = draft.trim()
      await post(caption ? `${caption}\n${url}` : url)
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Upload failed.') })
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const uploadFormImage = async (f: File | undefined, target: 'avatar' | 'cover') => {
    if (!f || !form || uploadingImage) return
    if (f.size > MAX_UPLOAD_BYTES) {
      setForm({ ...form, error: 'Image too large — max 15MB.' })
      return
    }
    setUploadingImage(target)
    try {
      const r: any = await uploadApi.upload(f)
      const url = r?.data?.cloudinary_url || r?.data?.url
      if (!url) throw new Error('Upload unavailable')
      setForm((cur) => cur ? { ...cur, error: null, ...(target === 'avatar' ? { avatar_url: url } : { cover_url: url, cover_theme: '' }) } : cur)
    } catch (e: any) {
      setForm((cur) => cur ? { ...cur, error: errorText(e, 'Upload failed.') } : cur)
    } finally {
      setUploadingImage(null)
    }
  }

  const reactPost = async (p: any, emoji: string) => {
    if (!openChannel) return
    try {
      const r = await channelApi.reactPost(openChannel.id, p.id, emoji)
      if (r?.success && r.data) {
        setPosts((list) => list.map((x: any) => (x.id === p.id ? { ...x, reactions: r.data.reactions || [] } : x)))
      } else setNotice({ kind: 'alert', text: r?.message || 'Could not react.' })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not react.') })
    }
  }

  const sharePost = async (p: any) => {
    const text = postText(p.content || '') || (p.content || '')
    try {
      if (navigator.share) await navigator.share({ title: openChannel?.name || 'Channel post', text })
      else {
        await navigator.clipboard.writeText(text)
        setNotice({ kind: 'status', text: 'Post copied.' })
      }
    } catch {}
  }

  /* ─── Phase 23.1: stream scroll + real forwarding ─── */
  const scrollStreamToBottom = (smooth: boolean) => {
    const el = detailScrollRef.current
    if (!el) return
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth && !reduced ? 'smooth' : 'auto' })
    } catch {
      el.scrollTop = el.scrollHeight
    }
    setShowJump(false)
  }
  const onDetailScroll = () => {
    const el = detailScrollRef.current
    if (!el) return
    setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 600)
  }
  /* Opening a channel lands on the latest post, like the screenshot;
     a live arrival while already at the bottom follows it down. */
  useEffect(() => {
    if (openId == null || feedLoading || detailTab !== 'posts' || postQuery.trim()) return
    if (pendingBottomRef.current) {
      pendingBottomRef.current = false
      requestAnimationFrame(() => scrollStreamToBottom(false))
    } else if (!showJump) {
      requestAnimationFrame(() => scrollStreamToBottom(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts, polls, feedLoading, openId, detailTab])

  const openForward = async (p: any, opener: HTMLElement | null) => {
    forwardOpenerRef.current = opener
    setPostMenuFor(null)
    setForwardFor(p)
    setForwardSelected([])
    setForwardError(null)
    setForwardLoading(true)
    try {
      const r = await convApi.list()
      const rows = Array.isArray(r?.data) ? r.data : []
      setForwardChats(rows.filter((row: any) => Number.isFinite(Number(row?.id))))
    } catch {
      setForwardChats([])
      setForwardError('Could not load your chats. Try again.')
    } finally {
      setForwardLoading(false)
    }
  }

  const submitForward = async () => {
    if (!openChannel || !forwardFor || forwardBusy) return
    if (forwardSelected.length === 0) {
      setForwardError('Choose at least one chat.')
      return
    }
    setForwardBusy(true)
    setForwardError(null)
    try {
      const r = await channelApi.forwardPost(openChannel.id, forwardFor.id, forwardSelected)
      if (r?.success && r.data) {
        const count = Number(r.data.forward_count)
        setPosts((list) =>
          list.map((x: any) =>
            x.id === forwardFor.id && Number.isFinite(count)
              ? { ...x, forward_count: count }
              : x,
          ),
        )
        const n = Array.isArray(r.data.forwarded_to) ? r.data.forwarded_to.length : forwardSelected.length
        setForwardFor(null)
        restoreFocus(forwardOpenerRef.current)
        toast(`Forwarded to ${n} ${n === 1 ? 'chat' : 'chats'}`, 'success')
      } else {
        setForwardError(r?.message || 'Forward failed. Try again.')
      }
    } catch (e: any) {
      setForwardError(errorText(e, 'Forward failed. Try again.'))
    } finally {
      setForwardBusy(false)
    }
  }

  const submitPoll = async () => {
    if (!openChannel || !canPostToChannel(openChannel) || !pollForm || pollForm.busy) return
    const invalid = validatePollForm(pollForm.question, pollForm.options)
    if (invalid) {
      setPollForm({ ...pollForm, error: invalid })
      return
    }
    setPollForm({ ...pollForm, busy: true, error: null })
    try {
      const r = await channelApi.createPoll(openChannel.id, {
        question: pollForm.question.trim(),
        options: pollForm.options.map((o) => o.trim()).filter(Boolean),
      })
      if (r?.success && r.data) {
        setPolls((list) => [r.data, ...list])
        setPollForm(null)
        setNotice({ kind: 'status', text: 'Poll posted.' })
        restoreFocus(pollOpenerRef.current)
      } else {
        setPollForm((cur) => cur ? { ...cur, busy: false, error: r?.message || 'Could not post poll.' } : cur)
      }
    } catch (e: any) {
      setPollForm((cur) => cur ? { ...cur, busy: false, error: errorText(e, 'Could not post poll.') } : cur)
    }
  }

  const votePoll = async (pollId: number, opts: number[]) => {
    if (!openChannel) return
    try {
      const r = await channelApi.votePoll(openChannel.id, pollId, opts)
      if (r?.success && r.data) setPolls((list) => list.map((x: any) => (x.id === pollId ? r.data : x)))
      else setNotice({ kind: 'alert', text: r?.message || 'Could not vote.' })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not vote.') })
    }
  }


  /* ─── Phase 23: edit/pin/search/share/admins/insights/live ─── */
  const saveEditPost = async () => {
    if (!openChannel || !editingPost || editingPost.busy) return
    const text = editingPost.text.trim()
    if (!text) {
      setEditingPost({ ...editingPost, error: 'Post text required.' })
      return
    }
    setEditingPost({ ...editingPost, busy: true, error: null })
    try {
      const r = await channelApi.editPost(openChannel.id, editingPost.id, text.slice(0, CHANNEL_POST_MAX))
      if (r?.success && r.data) {
        setPosts((list) => list.map((x: any) => (x.id === editingPost.id ? r.data : x)))
        setEditingPost(null)
        setNotice({ kind: 'status', text: 'Post updated.' })
      } else {
        setEditingPost((cur) => cur ? { ...cur, busy: false, error: r?.message || 'Could not edit this post.' } : cur)
      }
    } catch (e: any) {
      setEditingPost((cur) => cur ? { ...cur, busy: false, error: errorText(e, 'Could not edit this post.') } : cur)
    }
  }

  const togglePin = async (postRow: any) => {
    if (!openChannel) return
    try {
      const r = await channelApi.pinPost(openChannel.id, postRow.id, !postRow.is_pinned)
      if (r?.success && r.data) {
        setPosts((list) => list.map((x: any) => (x.id === postRow.id ? r.data : x)))
        setNotice({ kind: 'status', text: r.data.is_pinned ? 'Post pinned.' : 'Post unpinned.' })
      } else setNotice({ kind: 'alert', text: r?.message || 'Could not pin this post.' })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not pin this post.') })
    }
  }

  const searchPosts = async (value: string) => {
    setPostQuery(value)
    if (!openChannel) return
    const seq = ++feedSeq.current
    try {
      const r = await channelApi.posts(openChannel.id, value.trim() || undefined)
      if (seq !== feedSeq.current) return
      if (r?.success) {
        setPosts(Array.isArray(r.data) ? r.data : [])
        setFeedError(false)
      }
    } catch {
      if (seq === feedSeq.current) setNotice({ kind: 'alert', text: 'Post search failed. Try again.' })
    }
  }

  const shareLink = openChannel ? `${window.location.origin}/channel/${openChannel.id}` : ''
  useEffect(() => {
    let cancelled = false
    setShareQr(null)
    if (!shareOpen || !shareLink) return
    import('uqr')
      .then(({ encode }) => {
        if (cancelled) return
        const result = encode(shareLink, { ecc: 'M', border: 4 })
        let path = ''
        result.data.forEach((row: boolean[], y: number) => {
          row.forEach((dark: boolean, x: number) => {
            if (dark) path += `M${x} ${y}h1v1h-1z`
          })
        })
        if (path) setShareQr({ size: result.size, path })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [shareOpen, shareLink])

  const openShare = (opener: HTMLElement | null) => {
    shareOpenerRef.current = opener
    setMenuOpen(false)
    setShareOpen(true)
  }

  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(shareLink)
      setNotice({ kind: 'status', text: 'Channel link copied.' })
    } catch {
      setNotice({ kind: 'alert', text: 'Could not copy the link.' })
    }
  }

  const loadAboutExtras = async (c: Channel) => {
    if (admins == null && channelApi.admins) {
      try {
        const r = await channelApi.admins(c.id)
        if (r?.success) setAdmins(Array.isArray(r.data) ? r.data : [])
      } catch {}
    }
    if (insights == null && canPostToChannel(c) && channelApi.insights) {
      try {
        const r = await channelApi.insights(c.id)
        if (r?.success) setInsights(r.data)
      } catch {}
    }
  }

  const searchAdminCandidates = async (value: string) => {
    setAdminQuery(value)
    const q = value.trim().replace(/^@/, '')
    if (q.length < 2 || !usersApi?.search) {
      setAdminResults([])
      return
    }
    try {
      const r = await usersApi.search(q)
      if (r?.success) {
        const taken = new Set((admins || []).map((a: any) => a.user_id))
        setAdminResults((Array.isArray(r.data) ? r.data : []).filter((u: any) => !taken.has(u.id)))
      }
    } catch {}
  }

  const addAdmin = async (candidate: any) => {
    if (!openChannel || adminBusy) return
    setAdminBusy(true)
    try {
      const r = await channelApi.addAdmin(openChannel.id, candidate.username)
      if (r?.success && r.data) {
        setAdmins((list) => [...(list || []), r.data])
        setChannels((list) => list.map((x) => x.id === openChannel.id ? { ...x, admin_count: x.admin_count + 1 } : x))
        setAdminQuery('')
        setAdminResults([])
        setNotice({ kind: 'status', text: `${candidate.display_name || candidate.username} can now post as admin.` })
      } else setNotice({ kind: 'alert', text: r?.message || 'Could not add this admin.' })
    } catch (e: any) {
      setNotice({ kind: 'alert', text: errorText(e, 'Could not add this admin.') })
    } finally {
      setAdminBusy(false)
    }
  }

  /* Live: a new post/poll in the open channel refreshes the feed;
     anywhere else it refreshes unread badges. */
  useEffect(() => { openIdRef.current = openId }, [openId])
  useEffect(() => {
    const onChannelPost = (payload: any) => {
      if (payload?.channel_id == null) return
      if (payload.channel_id === openIdRef.current) {
        void loadFeed(payload.channel_id)
        void channelApi.markRead?.(payload.channel_id)?.catch?.(() => {})
      } else {
        void load(true)
      }
    }
    wsService.on('channel.post', onChannelPost)
    return () => wsService.off('channel.post', onChannelPost)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const avatar = (c: Channel, size: 'sm' | 'md' | 'lg') => (
    <span
      className={`channels-avatar channels-avatar-${size}`}
      style={{ background: swatchColor(c.avatar_theme, c.id), ...(size !== 'sm' ? { viewTransitionName: `channel-avatar-${c.id}` } : {}) } as CSSProperties}
      aria-hidden="true"
    >
      {c.avatar_url ? <img src={c.avatar_url} alt="" /> : (c.icon || c.name[0] || '?')}
    </span>
  )

  const rolePill = (c: Channel) => {
    const role = channelRole(c)
    if (role === 'owner') return <span className="channels-pill">Owner</span>
    if (role === 'admin') return <span className="channels-pill">Admin</span>
    if (role === 'following') return <span className="channels-pill channels-pill-quiet">Following</span>
    return null
  }

  const metaLine = (c: Channel & { muted?: boolean }) => {
    const bits = [
      compactPlural(c.follower_count, 'follower'),
      compactPlural(c.post_count, 'post'),
    ]
    const cat = categoryLabel(c.category)
    if (cat) bits.push(cat)
    if (c.muted) bits.push('Muted')
    return bits.join(' · ')
  }

  const channelCard = (c: Channel & { muted?: boolean }) => {
    const canOpen = canPostToChannel(c) || c.followed
    return (
      <li key={c.id}>
        <LongPressable
          onLongPress={() => { if (canOpen) { open(c); requestAnimationFrame(() => setMenuOpen(true)) } }}
          onSwipeRight={() => { if (!canOpen) void follow(c); else open(c) }}
          onSwipeLeft={() => { if (c.followed && !c.is_owner) void toggleMute(c.id) }}
        >
        <article className="channels-card">
          {canOpen ? (
            <button
              type="button"
              className="channels-card-main"
              data-channel-open={c.id}
              aria-label={`Open ${c.name}${c.unread_count > 0 ? `, ${c.unread_count} new ${c.unread_count === 1 ? 'post' : 'posts'}` : ''}`}
              onClick={() => open(c)}
            >
              {avatar(c, 'md')}
              <span className="channels-card-text">
                <span className="channels-card-title"><span>{c.name}</span>{rolePill(c)}</span>
                {c.description && <span className="channels-card-desc">{c.description}</span>}
                <span className="channels-card-meta">{metaLine(c)}</span>
              </span>
              {c.unread_count > 0 && (
                <span className="channels-unread-badge" aria-hidden="true">{c.unread_count > 99 ? '99+' : c.unread_count}</span>
              )}
              <ChevronRight className="channels-chevron" aria-hidden="true" />
            </button>
          ) : (
            <>
              <div className="channels-card-main channels-card-static">
                {avatar(c, 'md')}
                <span className="channels-card-text">
                  <span className="channels-card-title"><span>{c.name}</span></span>
                  {c.description && <span className="channels-card-desc">{c.description}</span>}
                  <span className="channels-card-meta">{metaLine(c)} · Follow to read posts</span>
                </span>
              </div>
              <button
                type="button"
                className="channels-primary-btn channels-follow-btn"
                disabled={busyFollowId === c.id}
                aria-label={`Follow ${c.name}`}
                onClick={() => void follow(c)}
              >
                {busyFollowId === c.id ? 'Following…' : 'Follow'}
              </button>
            </>
          )}
        </article>
        </LongPressable>
      </li>
    )
  }

  const emptyState = (title: string, body: string, action?: React.ReactNode) => (
    <div className="channels-empty">
      <Radio aria-hidden="true" />
      <h2>{title}</h2>
      <p>{body}</p>
      {action}
    </div>
  )

  const noticeBar = notice && (
    <div className={`channels-notice ${notice.kind === 'alert' ? 'channels-notice-alert' : ''}`} role={notice.kind === 'alert' ? 'alert' : 'status'}>
      <span>{notice.text}</span>
      <button type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}><X aria-hidden="true" /></button>
    </div>
  )

  const confirmCopy = () => {
    if (!confirmState || !openChannel) return { title: '', body: '', action: '' }
    switch (confirmState.kind) {
      case 'deleteChannel':
        return {
          title: `Delete ${openChannel.name}?`,
          body: 'The channel, its posts, polls, and followers will be removed. This cannot be undone.',
          action: 'Delete channel',
        }
      case 'unfollow':
        return {
          title: `Unfollow ${openChannel.name}?`,
          body: 'You will stop seeing its posts here. You can follow again from Discover.',
          action: 'Unfollow',
        }
      case 'deletePost':
        return { title: 'Delete this post?', body: 'Followers will no longer see it. This cannot be undone.', action: 'Delete post' }
      case 'deletePoll':
        return { title: 'Delete this poll?', body: 'The poll and its votes will be removed. This cannot be undone.', action: 'Delete poll' }
      case 'closePoll':
        return { title: 'Close this poll?', body: 'No more votes will be accepted. Results stay visible.', action: 'Close poll' }
      case 'removeAdmin':
        return {
          title: `Remove ${confirmState.adminName || 'this admin'}?`,
          body: 'They will no longer be able to post in this channel. Their past posts stay.',
          action: 'Remove admin',
        }
    }
  }

  const dialogs = (
    <>
      {form && (
        <div className="channels-dialog-scrim" onClick={() => !form.busy && (setForm(null), restoreFocus(formOpenerRef.current))}>
          <div
            ref={formRef}
            className="channels-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby={form.mode === 'edit' ? 'edit-channel-title' : 'new-channel-title'}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <DialogHeader
              titleId={form.mode === 'edit' ? 'edit-channel-title' : 'new-channel-title'}
              title={form.mode === 'edit' ? 'Edit channel' : 'Create channel'}
              closeLabel={form.mode === 'edit' ? 'Cancel editing' : 'Close new channel'}
              closeDisabled={form.busy}
              onClose={() => { setForm(null); restoreFocus(formOpenerRef.current) }}
            />
            <div className="channels-form-preview">
              <span className="channels-avatar channels-avatar-lg" style={{ background: swatchColor(form.avatar_theme || null, form.id ?? 0) }} aria-hidden="true">
                {form.avatar_url ? <img src={form.avatar_url} alt="" /> : (form.icon || (form.name.trim()[0] || '?'))}
              </span>
              <span>
                <strong>{form.name.trim() || 'Your channel'}</strong>
                <small>{form.desc.trim() || 'One-way updates for followers.'}</small>
              </span>
            </div>
            <label className="channels-field">
              <span>Name <small>{form.name.length}/{CHANNEL_NAME_MAX}</small></span>
              <input
                id={form.mode === 'edit' ? 'channel-edit-name' : 'channel-create-name'}
                value={form.name}
                maxLength={CHANNEL_NAME_MAX}
                autoFocus
                aria-label="Channel name"
                aria-invalid={!!form.error && !form.name.trim()}
                aria-describedby="channel-form-hint"
                onChange={(e) => setForm({ ...form, name: e.target.value, error: null })}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitForm() }}
              />
            </label>
            <label className="channels-field">
              <span>Description <small>{form.desc.length}/{CHANNEL_DESC_MAX}</small></span>
              <input
                id={form.mode === 'edit' ? 'channel-edit-desc' : 'channel-create-desc'}
                value={form.desc}
                maxLength={CHANNEL_DESC_MAX}
                aria-label="Channel description"
                onChange={(e) => setForm({ ...form, desc: e.target.value, error: null })}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitForm() }}
              />
            </label>
            <fieldset className="channels-fieldset">
              <legend>Category</legend>
              <div className="channels-chip-row">
                <button type="button" aria-pressed={form.category === ''} className={form.category === '' ? 'channels-chip channels-chip-active' : 'channels-chip'} onClick={() => setForm({ ...form, category: '' })}>None</button>
                {CHANNEL_CATEGORIES.map((cat) => (
                  <button key={cat.id} type="button" aria-pressed={form.category === cat.id} className={form.category === cat.id ? 'channels-chip channels-chip-active' : 'channels-chip'} onClick={() => setForm({ ...form, category: cat.id })}>
                    {cat.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="channels-fieldset">
              <legend>Icon</legend>
              <div className="channels-icon-row">
                {CHANNEL_ICONS.map((icon) => (
                  <button key={icon} type="button" aria-pressed={form.icon === icon} aria-label={`Channel icon ${icon}`} className={form.icon === icon ? 'channels-icon-choice channels-icon-choice-active' : 'channels-icon-choice'} onClick={() => setForm({ ...form, icon: form.icon === icon ? '' : icon })}>
                    {icon}
                  </button>
                ))}
              </div>
            </fieldset>
            <fieldset className="channels-fieldset">
              <legend>Colour</legend>
              <div className="channels-swatch-row">
                {SWATCHES.map((s) => (
                  <button key={s.id} type="button" aria-pressed={form.avatar_theme === s.id} aria-label={`Colour ${s.name}`} className={form.avatar_theme === s.id ? 'channels-swatch channels-swatch-active' : 'channels-swatch'} style={{ background: s.color }} onClick={() => setForm({ ...form, avatar_theme: form.avatar_theme === s.id ? '' : s.id, cover_theme: form.cover_theme === s.id ? '' : form.cover_theme })} />
                ))}
              </div>
            </fieldset>
            <div className="channels-upload-row">
              <button type="button" className="channels-secondary-btn" disabled={uploadingImage != null} onClick={() => avatarFileRef.current?.click()}>
                <ImagePlus aria-hidden="true" /> {uploadingImage === 'avatar' ? 'Uploading…' : form.avatar_url ? 'Replace photo' : 'Add photo'}
              </button>
              {form.avatar_url && (
                <button type="button" className="channels-secondary-btn" onClick={() => setForm({ ...form, avatar_url: '' })}>Remove photo</button>
              )}
              <button type="button" className="channels-secondary-btn" disabled={uploadingImage != null} onClick={() => coverFileRef.current?.click()}>
                <ImagePlus aria-hidden="true" /> {uploadingImage === 'cover' ? 'Uploading…' : form.cover_url ? 'Replace cover' : 'Add cover'}
              </button>
              {form.cover_url && (
                <button type="button" className="channels-secondary-btn" onClick={() => setForm({ ...form, cover_url: '' })}>Remove cover</button>
              )}
              <input ref={avatarFileRef} type="file" accept="image/*" hidden aria-hidden="true" tabIndex={-1} onChange={(e) => { void uploadFormImage(e.target.files?.[0], 'avatar'); e.target.value = '' }} />
              <input ref={coverFileRef} type="file" accept="image/*" hidden aria-hidden="true" tabIndex={-1} onChange={(e) => { void uploadFormImage(e.target.files?.[0], 'cover'); e.target.value = '' }} />
            </div>
            <p id="channel-form-hint" className="channels-hint" aria-live="polite">
              {form.error || (!form.name.trim() ? 'Add a name to continue.' : 'You and your admins can post. Anyone can discover and follow.')}
            </p>
            <div className="channels-dialog-actions">
              <button type="button" className="channels-secondary-btn" disabled={form.busy} onClick={() => { setForm(null); restoreFocus(formOpenerRef.current) }}>Cancel</button>
              <button type="button" className="channels-primary-btn" disabled={form.busy || !!validateChannelForm(form.name, form.desc)} onClick={() => void submitForm()}>
                {form.busy ? 'Saving…' : form.mode === 'edit' ? 'Save changes' : 'Create channel'}
              </button>
            </div>
          </div>
        </div>
      )}

      {pollForm && (
        <div className="channels-dialog-scrim" onClick={() => !pollForm.busy && (setPollForm(null), restoreFocus(pollOpenerRef.current))}>
          <div ref={pollRef} className="channels-dialog channels-dialog-small" role="dialog" aria-modal="true" aria-labelledby="create-poll-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <DialogHeader
              titleId="create-poll-title"
              title="Create poll"
              closeLabel="Cancel poll"
              closeDisabled={pollForm.busy}
              onClose={() => { setPollForm(null); restoreFocus(pollOpenerRef.current) }}
            />
            <label className="channels-field">
              <span>Question</span>
              <input value={pollForm.question} maxLength={500} autoFocus aria-label="Poll question" onChange={(e) => setPollForm({ ...pollForm, question: e.target.value, error: null })} />
            </label>
            {pollForm.options.map((option, i) => (
              <div key={i} className="channels-poll-option">
                <label className="channels-field">
                  <span>Option {i + 1}</span>
                  <input value={option} maxLength={200} aria-label={`Poll option ${i + 1}`} onChange={(e) => setPollForm({ ...pollForm, error: null, options: pollForm.options.map((o, j) => (j === i ? e.target.value : o)) })} />
                </label>
                {pollForm.options.length > 2 && (
                  <button type="button" className="channels-icon-btn" aria-label={`Remove option ${i + 1}`} onClick={() => setPollForm({ ...pollForm, options: pollForm.options.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></button>
                )}
              </div>
            ))}
            {pollForm.options.length < 8 && (
              <button type="button" className="channels-secondary-btn" onClick={() => setPollForm({ ...pollForm, options: [...pollForm.options, ''] })}>
                <Plus aria-hidden="true" /> Add option
              </button>
            )}
            <p className="channels-hint" aria-live="polite">{pollForm.error || 'Followers can vote once. You can close the poll later.'}</p>
            <div className="channels-dialog-actions">
              <button type="button" className="channels-secondary-btn" disabled={pollForm.busy} onClick={() => { setPollForm(null); restoreFocus(pollOpenerRef.current) }}>Cancel</button>
              <button type="button" className="channels-primary-btn" disabled={pollForm.busy || !!validatePollForm(pollForm.question, pollForm.options)} onClick={() => void submitPoll()}>
                {pollForm.busy ? 'Posting…' : 'Post poll'}
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmState && openChannel && (
        <div className="channels-dialog-scrim" onClick={() => !confirmState.busy && (setConfirmState(null), restoreFocus(confirmOpenerRef.current))}>
          <div ref={confirmRef} className="channels-dialog channels-dialog-small" role="alertdialog" aria-modal="true" aria-labelledby="channel-confirm-title" aria-describedby="channel-confirm-desc" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <h2 id="channel-confirm-title">{confirmCopy().title}</h2>
            <p id="channel-confirm-desc" className="channels-confirm-body">{confirmCopy().body}</p>
            {confirmState.error && <p className="channels-hint channels-hint-alert" role="alert">{confirmState.error}</p>}
            <div className="channels-dialog-actions">
              <button type="button" className="channels-secondary-btn" autoFocus disabled={confirmState.busy} onClick={() => { setConfirmState(null); restoreFocus(confirmOpenerRef.current) }}>Cancel</button>
              <button type="button" className={confirmState.kind === 'closePoll' || confirmState.kind === 'unfollow' ? 'channels-primary-btn' : 'channels-danger-btn'} disabled={confirmState.busy} onClick={() => void runConfirm()}>
                {confirmState.busy ? 'Working…' : confirmCopy().action}
              </button>
            </div>
          </div>
        </div>
      )}

      {shareOpen && openChannel && (
        <div className="channels-dialog-scrim" onClick={() => { setShareOpen(false); restoreFocus(shareOpenerRef.current) }}>
          <div ref={shareRef} className="channels-dialog channels-dialog-small" role="dialog" aria-modal="true" aria-labelledby="share-channel-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <DialogHeader
              titleId="share-channel-title"
              title={`Share ${openChannel.name}`}
              closeLabel="Close share"
              onClose={() => { setShareOpen(false); restoreFocus(shareOpenerRef.current) }}
            />
            <p className="channels-hint">Anyone with this link can preview the channel and follow it. They need a Kronizen account to read posts.</p>
            {shareQr && (
              <svg
                className="channels-share-qr"
                viewBox={`0 0 ${shareQr.size} ${shareQr.size}`}
                role="img"
                aria-label={`QR code linking to ${openChannel.name}`}
              >
                <rect width={shareQr.size} height={shareQr.size} fill="#ffffff" />
                <path d={shareQr.path} fill="#111111" />
              </svg>
            )}
            <div className="channels-share-link">
              <Link2 aria-hidden="true" />
              <span>{shareLink}</span>
            </div>
            <div className="channels-dialog-actions">
              <button type="button" className="channels-secondary-btn" onClick={() => void copyShareLink()}>
                <Copy aria-hidden="true" /> Copy link
              </button>
              {typeof navigator !== 'undefined' && 'share' in navigator && (
                <button
                  type="button"
                  className="channels-primary-btn"
                  onClick={() => { void navigator.share({ title: openChannel.name, text: `Follow ${openChannel.name} on Kronizen`, url: shareLink }).catch(() => {}) }}
                >
                  <Share2 aria-hidden="true" /> Share…
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {forwardFor && openChannel && (
        <div className="channels-dialog-scrim" onClick={() => !forwardBusy && (setForwardFor(null), restoreFocus(forwardOpenerRef.current))}>
          <div ref={forwardRef} className="channels-dialog channels-dialog-small" role="dialog" aria-modal="true" aria-labelledby="forward-post-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
            <DialogHeader
              titleId="forward-post-title"
              title="Forward post"
              closeLabel="Close forward"
              closeDisabled={forwardBusy}
              onClose={() => { setForwardFor(null); restoreFocus(forwardOpenerRef.current) }}
            />
            <p className="channels-forward-preview">
              {postText(forwardFor.content || '') || 'Media post'} · from {openChannel.name}
            </p>
            {forwardLoading ? (
              <p className="channels-hint" role="status">Loading your chats…</p>
            ) : forwardChats.length === 0 ? (
              <p className="channels-hint">No chats yet. Start a chat or group first, then forward here.</p>
            ) : (
              <ul className="channels-forward-list" aria-label="Choose chats to forward to">
                {forwardChats.map((row: any) => {
                  const id = Number(row.id)
                  const checked = forwardSelected.includes(id)
                  const title = row.title || 'Chat'
                  return (
                    <li key={id}>
                      <label className="channels-forward-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={forwardBusy}
                          aria-label={`Forward to ${title}`}
                          onChange={() =>
                            setForwardSelected((list) =>
                              checked ? list.filter((x) => x !== id) : [...list, id],
                            )
                          }
                        />
                        <span className="channels-admin-avatar" aria-hidden="true">
                          {row.avatar_url ? <img src={row.avatar_url} alt="" /> : String(title)[0]}
                        </span>
                        <span className="channels-admin-text">
                          <strong>{title}</strong>
                          <small>{row.is_group ? 'Group' : 'Chat'}</small>
                        </span>
                      </label>
                    </li>
                  )
                })}
              </ul>
            )}
            {forwardError && <p className="channels-hint channels-hint-alert" role="alert">{forwardError}</p>}
            <div className="channels-dialog-actions">
              <button type="button" className="channels-secondary-btn" disabled={forwardBusy} onClick={() => { setForwardFor(null); restoreFocus(forwardOpenerRef.current) }}>Cancel</button>
              <button
                type="button"
                className="channels-primary-btn"
                disabled={forwardBusy || forwardLoading || forwardSelected.length === 0}
                onClick={() => void submitForward()}
              >
                {forwardBusy ? 'Forwarding…' : forwardSelected.length > 1 ? `Forward to ${forwardSelected.length} chats` : 'Forward'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )

  /* ═══════════ DETAIL ═══════════ */
  if (openChannel) {
    const c = openChannel
    const feed = [
      ...posts.map((p: any) => ({ kind: 'post' as const, at: p.created_at, p })),
      ...polls.map((pl: any) => ({ kind: 'poll' as const, at: pl.created_at, pl })),
    ].sort((a, b) => new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime())
    const visibleFeed = detailTab === 'media'
      ? feed.filter((it) => it.kind === 'post' && postHasMedia(it.p.content || ''))
      : feed
    // Media tab: post media only. The channel photo/cover are identity
    // images and get their own labelled tiles, never stretched banners.
    const mediaItems = extractChannelMedia(posts, [c.avatar_url, c.cover_url])
    const dayGroups: { label: string; key: string; items: typeof visibleFeed }[] = []
    for (const item of visibleFeed) {
      const key = fmtDay(item.at)
      const last = dayGroups[dayGroups.length - 1]
      if (last && last.key === key) last.items.push(item)
      else dayGroups.push({ label: channelDayLabel(item.at), key, items: [item] })
    }

    const renderPost = (p: any) => {
      const imgs = postImages(p.content || '')
      const vids = postVideos(p.content || '')
      const text = postText(p.content || '')
      const mine = user?.id != null && p.sender_id === user.id
      const editing = editingPost?.id === p.id ? editingPost : null
      const canManage = c.is_owner || mine
      const summary = summarizeReactions(p.reactions)
      const forwardCount = Math.max(0, Number(p.forward_count) || 0)
      const byline =
        p.sender_display_name && p.sender_id !== c.owner_id
          ? `by ${p.sender_display_name}`
          : null
      const menuOpenForPost = postMenuFor === p.id
      const closePostMenu = () => {
        setPostMenuFor(null)
        restoreFocus(postMenuBtnRef.current)
      }
      return (
        <article key={p.id} className="channels-post" data-channel-post={p.id}>
          <LongPressable
            className="channels-bubble-wrap"
            onLongPress={() => { if (!editing) setReactFor(p.id) }}
          >
            <div className="channels-bubble">
              {(byline || p.is_pinned) && (
                <p className="channels-bubble-byline">
                  {p.is_pinned && <Pin aria-hidden="true" />}
                  <span>{[p.is_pinned ? 'Pinned' : null, byline].filter(Boolean).join(' · ')}</span>
                </p>
              )}
              <button
                ref={menuOpenForPost ? postMenuBtnRef : undefined}
                type="button"
                className="channels-bubble-chevron"
                aria-label="Post actions"
                aria-haspopup="menu"
                aria-expanded={menuOpenForPost}
                onClick={(e) => {
                  postMenuBtnRef.current = e.currentTarget
                  setPostMenuFor((cur) => (cur === p.id ? null : p.id))
                }}
              >
                <ChevronDown aria-hidden="true" />
              </button>
              {menuOpenForPost && (
                <>
                  <div className="channels-menu-scrim" onClick={closePostMenu} />
                  <div
                    className="channels-post-menu kryzen-menu-popover"
                    role="menu"
                    aria-label="Post actions"
                    onKeyDown={handleMenuKeyDown}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setPostMenuFor(null); setReactFor(p.id) }}
                    >
                      <SmilePlus aria-hidden="true" /> React
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={(e) => void openForward(p, postMenuBtnRef.current || e.currentTarget)}
                    >
                      <Forward aria-hidden="true" /> Forward
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { closePostMenu(); void sharePost(p) }}
                    >
                      <Share2 aria-hidden="true" /> Share outside Kronizen
                    </button>
                    {canPostToChannel(c) && (
                      <button
                        type="button"
                        role="menuitem"
                        aria-label={p.is_pinned ? 'Unpin post' : 'Pin post'}
                        aria-pressed={!!p.is_pinned}
                        onClick={() => { closePostMenu(); void togglePin(p) }}
                      >
                        {p.is_pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                        {p.is_pinned ? 'Unpin post' : 'Pin post'}
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        role="menuitem"
                        aria-label="Edit post"
                        onClick={() => {
                          setPostMenuFor(null)
                          setEditingPost({ id: p.id, text: p.content || '', busy: false, error: null })
                        }}
                      >
                        <Pencil aria-hidden="true" /> Edit post
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        role="menuitem"
                        className="channels-menu-danger"
                        aria-label="Delete post"
                        onClick={() =>
                          openConfirm(
                            { kind: 'deletePost', postId: p.id, error: null, busy: false },
                            postMenuBtnRef.current,
                          )
                        }
                      >
                        <Trash2 aria-hidden="true" /> Delete post
                      </button>
                    )}
                  </div>
                </>
              )}
              {editing ? (
                <div className="channels-edit-post">
                  <label className="channels-field">
                    <span>Edit post</span>
                    <textarea
                      value={editing.text}
                      maxLength={CHANNEL_POST_MAX}
                      rows={3}
                      autoFocus
                      aria-label="Edit post text"
                      onChange={(e) => setEditingPost({ ...editing, text: e.target.value, error: null })}
                    />
                  </label>
                  {editing.error && <p className="channels-hint channels-hint-alert" role="alert">{editing.error}</p>}
                  <div className="channels-dialog-actions">
                    <button type="button" className="channels-secondary-btn" disabled={editing.busy} onClick={() => setEditingPost(null)}>Cancel</button>
                    <button type="button" className="channels-primary-btn" disabled={editing.busy || !editing.text.trim()} onClick={() => void saveEditPost()}>
                      {editing.busy ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {imgs.map((u) => (
                    <a key={u} href={u} target="_blank" rel="noreferrer" className="channels-post-media" aria-label="Open full image">
                      <img src={u} alt="" loading="lazy" decoding="async" />
                    </a>
                  ))}
                  {vids.map((u) => (
                    <video key={u} src={u} controls playsInline preload="metadata" className="channels-post-video" />
                  ))}
                  {text && <p className="channels-post-text">{text}</p>}
                </>
              )}
              <p className="channels-bubble-meta">
                {p.edited_at && <span>edited</span>}
                <time dateTime={p.created_at || undefined}>{fmtTime(p.created_at)}</time>
              </p>
            </div>
          </LongPressable>
          <div className="channels-post-pills">
            <button
              type="button"
              className={summary.mine ? 'channels-reaction-pill channels-reaction-mine' : 'channels-reaction-pill'}
              aria-label={
                summary.total > 0
                  ? `Reactions: ${summary.total}. React to post`
                  : 'React to post'
              }
              aria-expanded={reactFor === p.id}
              onClick={() => setReactFor((cur) => (cur === p.id ? null : p.id))}
            >
              {summary.total > 0 ? (
                <>
                  <span className="channels-reaction-emojis" aria-hidden="true">
                    {summary.emojis.map((emoji) => (
                      <span key={emoji}>{emoji}</span>
                    ))}
                  </span>
                  <span aria-hidden="true">{compact(summary.total)}</span>
                </>
              ) : (
                <>
                  <SmilePlus aria-hidden="true" />
                  <span>React</span>
                </>
              )}
            </button>
            <button
              type="button"
              className="channels-forward-pill"
              aria-label={
                forwardCount > 0
                  ? `Forward post, forwarded ${forwardCount} ${forwardCount === 1 ? 'time' : 'times'}`
                  : 'Forward post'
              }
              onClick={(e) => void openForward(p, e.currentTarget)}
            >
              <Forward aria-hidden="true" />
              {forwardCount > 0 && <span aria-hidden="true">{compact(forwardCount)}</span>}
            </button>
          </div>
          {reactFor === p.id && (
            <div className="channels-react-row" role="group" aria-label="Choose a reaction">
              {REACT_EMOJIS.map((emoji) => {
                const reacted = (p.reactions || []).some((r: any) => r.emoji === emoji && r.mine)
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`React ${emoji}`}
                    aria-pressed={reacted}
                    className={reacted ? 'channels-react-choice channels-react-choice-active' : 'channels-react-choice'}
                    onClick={() => { void reactPost(p, emoji); setReactFor(null) }}
                  >
                    {emoji}
                  </button>
                )
              })}
            </div>
          )}
        </article>
      )
    }

    return (
      <section className="channels-panel channels-panel-detail kz29-panel" aria-label={`Channel ${c.name}`}>
        <PanelHeader
          className="channels-channel-header"
          title={
            <span className="channels-detail-title">
              {avatar(c, 'sm')}
              <span className="channels-detail-title-text">
                <span className="channels-detail-name">{c.name}</span>
                <small>{compactPlural(c.follower_count, 'follower')}</small>
              </span>
            </span>
          }
          description="Channel"
          leading={<BackButton label="Back to channels" onClick={backToList} />}
          actions={
          <>
          {!c.is_owner && c.followed && (
            <button
              type="button"
              className="channels-mute-btn"
              aria-pressed={c.muted}
              aria-label={c.muted ? 'Unmute channel' : 'Mute channel'}
              disabled={busyMuteId === c.id}
              onClick={() => void toggleMute(c.id)}
            >
              {c.muted ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
              <span>{c.muted ? 'Muted' : 'Mute'}</span>
            </button>
          )}
          <div className="channels-menu-wrap">
            <button
              ref={menuBtnRef}
              type="button"
              className="panel-nav-btn"
              aria-label="Channel menu"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <MoreVertical aria-hidden="true" />
            </button>
            {menuOpen && (
              <>
                <div className="channels-menu-scrim" onClick={() => setMenuOpen(false)} />
                <div className="channels-menu kryzen-menu-popover" role="menu" aria-label="Channel actions" onKeyDown={handleMenuKeyDown}>
                  <button type="button" role="menuitem" onClick={() => openShare(menuBtnRef.current)}>
                    <Share2 aria-hidden="true" /> Share channel
                  </button>
                  {c.is_owner && (
                    <button type="button" role="menuitem" onClick={(e) => openForm(editForm(c), menuBtnRef.current)}>
                      <Pencil aria-hidden="true" /> Edit channel
                    </button>
                  )}
                  {!c.is_owner && c.followed && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setMenuOpen(false); void toggleMute(c.id) }}
                      aria-pressed={c.muted}
                      disabled={busyMuteId === c.id}
                    >
                      {c.muted ? <Bell aria-hidden="true" /> : <BellOff aria-hidden="true" />}
                      {c.muted ? 'Unmute' : 'Mute'}
                    </button>
                  )}
                  {!c.is_owner && c.followed && (
                    <button type="button" role="menuitem" onClick={() => openConfirm({ kind: 'unfollow', error: null, busy: false }, menuBtnRef.current)}>
                      <X aria-hidden="true" /> Unfollow
                    </button>
                  )}
                  {c.is_owner && (
                    <button type="button" role="menuitem" className="channels-menu-danger" onClick={() => openConfirm({ kind: 'deleteChannel', error: null, busy: false }, menuBtnRef.current)}>
                      <Trash2 aria-hidden="true" /> Delete channel
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
          </>
          }
        />

        {noticeBar}
        <div
          className="channels-scroll channels-detail-scroll"
          ref={detailScrollRef}
          onScroll={onDetailScroll}
        >
          <div className="channels-hero channels-hero-compact channels-hero-slim">
            {c.cover_url && <img className="channels-cover" src={c.cover_url} alt="" />}
            <div className="channels-hero-main">
              <div className="channels-hero-text">
                <p>
                  {compactPlural(c.post_count, 'post')}
                  {categoryLabel(c.category) ? ` · ${categoryLabel(c.category)}` : ''}
                  {c.created_at ? ` · Created ${fmtDate(c.created_at)}` : ''}
                </p>
              </div>
              {rolePill(c)}
            </div>
            {c.description && <p className="channels-hero-desc">{c.description}</p>}
            <div className="channels-hero-actions">
              <button type="button" className="channels-secondary-btn" onClick={(e) => openShare(e.currentTarget)}>
                <Share2 aria-hidden="true" /> Share
              </button>
              {c.is_owner && (
                <button type="button" className="channels-secondary-btn" onClick={(e) => openForm(editForm(c), e.currentTarget)}>
                  <Pencil aria-hidden="true" /> Edit channel
                </button>
              )}
              {!c.is_owner && c.followed && (
                <button
                  type="button"
                  className="channels-secondary-btn"
                  onClick={(e) => openConfirm({ kind: 'unfollow', error: null, busy: false }, e.currentTarget)}
                >
                  <Check aria-hidden="true" /> Following
                </button>
              )}
            </div>
          </div>

          <div
            className="channels-segmented channels-detail-tabs"
            role="tablist"
            aria-label="Channel sections"
            {...swipeTabHandlers(DETAIL_TABS.findIndex((t) => t.id === detailTab), DETAIL_TABS.length, (i) => setDetailTab(DETAIL_TABS[i].id))}
            onKeyDown={(e) => {
              const i = DETAIL_TABS.findIndex((t) => t.id === detailTab)
              let next: number | null = null
              if (e.key === 'ArrowRight') next = (i + 1) % DETAIL_TABS.length
              else if (e.key === 'ArrowLeft') next = (i - 1 + DETAIL_TABS.length) % DETAIL_TABS.length
              else if (e.key === 'Home') next = 0
              else if (e.key === 'End') next = DETAIL_TABS.length - 1
              if (next != null) {
                e.preventDefault()
                setDetailTab(DETAIL_TABS[next].id)
                document.getElementById(`channel-tab-${DETAIL_TABS[next].id}`)?.focus()
              }
            }}
          >
            {DETAIL_TABS.map((t) => (
              <button
                key={t.id}
                id={`channel-tab-${t.id}`}
                type="button"
                role="tab"
                aria-selected={detailTab === t.id}
                aria-controls={`channel-panel-${t.id}`}
                tabIndex={detailTab === t.id ? 0 : -1}
                className={detailTab === t.id ? 'channels-segment channels-segment-active' : 'channels-segment'}
                onClick={() => { setDetailTab(t.id); if (t.id === 'about') void loadAboutExtras(c) }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {detailTab === 'posts' && posts.some((p: any) => p.is_pinned) && !postQuery.trim() && (
            <div className="channels-pinned-banner" aria-label="Pinned posts">
              {posts.filter((p: any) => p.is_pinned).map((p: any) => (
                <button
                  key={p.id}
                  type="button"
                  className="channels-pinned-item"
                  aria-label={`Go to pinned post: ${(postText(p.content || '') || 'media post').slice(0, 80)}`}
                  onClick={() => {
                    const el = document.querySelector(`[data-channel-post="${p.id}"]`)
                    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
                    el?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
                  }}
                >
                  <Pin aria-hidden="true" />
                  <span>{postText(p.content || '') || 'Pinned media post'}</span>
                </button>
              ))}
            </div>
          )}
          {detailTab === 'posts' && (
            <div className="channels-search channels-post-search">
              <Search aria-hidden="true" />
              <input
                value={postQuery}
                aria-label="Search posts in this channel"
                placeholder="Search posts"
                onChange={(e) => void searchPosts(e.target.value)}
              />
              {postQuery && (
                <button type="button" aria-label="Clear post search" onClick={() => void searchPosts('')}><X aria-hidden="true" /></button>
              )}
            </div>
          )}
          <div role="tabpanel" id={`channel-panel-${detailTab}`} aria-labelledby={`channel-tab-${detailTab}`}>
            {detailTab === 'about' ? (
              <div className="channels-about">
                <h2>About</h2>
                <p>{c.description || 'No description yet.'}</p>
                <dl>
                  <div><dt>Your role</dt><dd>{c.is_owner ? 'Owner — you and your admins can post' : c.is_admin ? 'Admin — you can post and pin' : 'Follower — you can read, react, and vote'}</dd></div>
                  <div><dt>Followers</dt><dd>{c.follower_count}</dd></div>
                  <div><dt>Posts</dt><dd>{c.post_count}</dd></div>
                  <div><dt>Admins</dt><dd>{c.admin_count}</dd></div>
                  {categoryLabel(c.category) && <div><dt>Category</dt><dd>{categoryLabel(c.category)}</dd></div>}
                  {c.created_at && <div><dt>Created</dt><dd>{fmtDate(c.created_at)}</dd></div>}
                  <div><dt>Visibility</dt><dd>Public — anyone can discover and follow. Posts are visible to the owner, admins, and followers.</dd></div>
                  {!c.is_owner && c.followed && (
                    <div><dt>Notifications</dt><dd>{c.muted ? 'Muted — no notifications for new posts' : 'On — notified about new posts'} · syncs across your devices</dd></div>
                  )}
                </dl>

                <h2 className="channels-about-subhead"><ShieldCheck aria-hidden="true" /> Admins</h2>
                {admins == null ? (
                  <p className="channels-hint">Loading admins…</p>
                ) : admins.length === 0 ? (
                  <p className="channels-hint">No admins yet. Only the owner can post.</p>
                ) : (
                  <ul className="channels-admin-list">
                    {admins.map((a: any) => (
                      <li key={a.user_id}>
                        <button type="button" disabled={!a.username} onClick={() => a.username && openProfile(a.username)} aria-label={`View ${a.display_name || a.username}'s profile`} style={{ display: 'flex', alignItems: 'center', gap: 11, flex: 1, minWidth: 0, minHeight: 48, background: 'none', border: 'none', padding: 0, textAlign: 'left', cursor: a.username ? 'pointer' : 'default', color: 'inherit' }}>
                          <span className="channels-admin-avatar" aria-hidden="true">
                            {a.avatar_url ? <img src={a.avatar_url} alt="" /> : (a.display_name || a.username || '?')[0]}
                          </span>
                          <span className="channels-admin-text">
                            <strong>{a.display_name || a.username}</strong>
                            <small>@{a.username}</small>
                          </span>
                        </button>
                        {c.is_owner && (
                          <button
                            type="button"
                            className="channels-secondary-btn"
                            aria-label={`Remove admin ${a.display_name || a.username}`}
                            onClick={(e) => openConfirm({ kind: 'removeAdmin', adminId: a.user_id, adminName: a.display_name || a.username, error: null, busy: false }, e.currentTarget)}
                          >
                            Remove
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {c.is_owner && (
                  <div className="channels-admin-add">
                    <label className="channels-field">
                      <span>Add an admin by name or username</span>
                      <input
                        value={adminQuery}
                        aria-label="Search people to make admin"
                        placeholder="Search people…"
                        onChange={(e) => void searchAdminCandidates(e.target.value)}
                      />
                    </label>
                    {adminResults.length > 0 && (
                      <ul className="channels-admin-list">
                        {adminResults.map((u: any) => (
                          <li key={u.id}>
                            <span className="channels-admin-avatar" aria-hidden="true">
                              {u.avatar_url ? <img src={u.avatar_url} alt="" /> : (u.display_name || u.username || '?')[0]}
                            </span>
                            <span className="channels-admin-text">
                              <strong>{u.display_name || u.username}</strong>
                              <small>@{u.username}</small>
                            </span>
                            <button
                              type="button"
                              className="channels-primary-btn"
                              disabled={adminBusy}
                              aria-label={`Make ${u.display_name || u.username} an admin`}
                              onClick={() => void addAdmin(u)}
                            >
                              Make admin
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="channels-hint">Admins can post, create polls, and pin posts. Only you can edit or delete the channel and manage admins.</p>
                  </div>
                )}

                {canPostToChannel(c) && (
                  <>
                    <h2 className="channels-about-subhead"><BarChart3 aria-hidden="true" /> Insights</h2>
                    {insights == null ? (
                      <p className="channels-hint">Loading insights…</p>
                    ) : (
                      <dl>
                        <div><dt>Followers</dt><dd>{insights.followers} ({insights.new_followers_7d} new in 7 days)</dd></div>
                        <div><dt>Posts</dt><dd>{insights.posts} ({insights.posts_7d} in 7 days)</dd></div>
                        <div><dt>Reactions</dt><dd>{insights.reactions}</dd></div>
                        <div><dt>Forwards</dt><dd>{insights.forwards ?? 0}</dd></div>
                        <div><dt>Poll votes</dt><dd>{insights.poll_votes} across {insights.polls} {insights.polls === 1 ? 'poll' : 'polls'}</dd></div>
                        {insights.top_post && (
                          <div><dt>Most reacted post</dt><dd>{insights.top_post.snippet} · {insights.top_post.reactions} reactions</dd></div>
                        )}
                      </dl>
                    )}
                    <p className="channels-hint">Real counts only — Kronizen does not track post views.</p>
                  </>
                )}
              </div>
            ) : feedLoading ? (
              <div className="channels-skeleton" role="status" aria-label="Loading posts">
                {[0, 1].map((i) => <div key={i}><span /><p><i /><i /></p></div>)}
              </div>
            ) : feedError ? (
              emptyState('Couldn’t load posts', 'Check your connection and try again.', (
                <button type="button" className="channels-primary-btn" onClick={() => void loadFeed(c.id)}>Try again</button>
              ))
            ) : detailTab === 'media' ? (
              <div className="channels-media">
                {(c.avatar_url || c.cover_url) && (
                  <section aria-labelledby="channels-media-identity">
                    <h2 id="channels-media-identity" className="channels-media-heading">Channel images</h2>
                    <div className="channels-media-identity">
                      {c.avatar_url && (
                        <figure className="channels-media-identity-item">
                          <a href={c.avatar_url} target="_blank" rel="noreferrer" className="channels-media-tile channels-media-tile-photo" aria-label={`Open channel photo for ${c.name}`}>
                            <img src={c.avatar_url} alt="" loading="lazy" decoding="async" />
                          </a>
                          <figcaption>Channel photo</figcaption>
                        </figure>
                      )}
                      {c.cover_url && (
                        <figure className="channels-media-identity-item channels-media-identity-cover">
                          <a href={c.cover_url} target="_blank" rel="noreferrer" className="channels-media-tile channels-media-tile-cover" aria-label={`Open channel cover for ${c.name}`}>
                            <img src={c.cover_url} alt="" loading="lazy" decoding="async" />
                          </a>
                          <figcaption>Channel cover</figcaption>
                        </figure>
                      )}
                    </div>
                  </section>
                )}
                <section aria-labelledby="channels-media-posts">
                  <h2 id="channels-media-posts" className="channels-media-heading">Post media</h2>
                  {mediaItems.length === 0 ? (
                    <p className="channels-media-empty">No post media yet. Photos and videos shared in posts will appear here.</p>
                  ) : (
                    <ul className="channels-media-grid">
                      {mediaItems.map((item) => (
                        <li key={`${item.postId}:${item.url}`}>
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="channels-media-tile"
                            aria-label={`Open ${item.kind} from ${c.name}${item.createdAt ? `, ${fmtDay(item.createdAt)}` : ''}`}
                          >
                            {item.kind === 'video' ? (
                              <>
                                <video src={item.url} muted playsInline preload="metadata" aria-hidden="true" />
                                <span className="channels-media-play" aria-hidden="true"><Play /></span>
                              </>
                            ) : (
                              <img src={item.url} alt="" loading="lazy" decoding="async" />
                            )}
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            ) : visibleFeed.length === 0 ? (
              <div className="channels-stream">
                {postQuery.trim() && detailTab === 'posts' ? (
                  emptyState(
                    'No posts match',
                    `Nothing matches “${postQuery.trim()}” in this channel.`,
                    <button type="button" className="channels-secondary-btn" onClick={() => void searchPosts('')}>Clear search</button>,
                  )
                ) : emptyState(
                  'No posts yet',
                  canPostToChannel(c) ? 'Share the first update with your followers.' : 'New updates will appear here.',
                  canPostToChannel(c) && detailTab === 'posts' ? (
                    <button type="button" className="channels-primary-btn" onClick={() => composerRef.current?.focus()}>Write a post</button>
                  ) : undefined,
                )}
              </div>
            ) : (
              <div className="channels-stream">
                {dayGroups.map((g) => (
                  <div key={g.key} className="channels-day">
                    <h2 className="channels-day-label"><span>{g.label}</span></h2>
                    <div className="channels-feed">
                      {g.items.map((item) =>
                        item.kind === 'poll' ? (
                          <article key={`poll-${item.pl.id}`} className="channels-post">
                            <div className="channels-bubble channels-bubble-poll">
                              <p className="channels-bubble-byline">
                                <BarChart3 aria-hidden="true" />
                                <span>Poll</span>
                              </p>
                              <PollCard
                                poll={item.pl}
                                userId={user?.id}
                                onVote={(id, opts) => void votePoll(id, opts)}
                                onDelete={(id) => openConfirm({ kind: 'deletePoll', pollId: id, error: null, busy: false }, document.activeElement as HTMLElement)}
                                onClosePoll={c.is_owner || item.pl.creator_id === user?.id ? (id) => openConfirm({ kind: 'closePoll', pollId: id, error: null, busy: false }, document.activeElement as HTMLElement) : undefined}
                              />
                              <p className="channels-bubble-meta">
                                <time dateTime={item.pl.created_at || undefined}>{fmtTime(item.pl.created_at)}</time>
                              </p>
                            </div>
                          </article>
                        ) : renderPost(item.p),
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {showJump && detailTab === 'posts' && (
          <button
            type="button"
            className="channels-jump-btn"
            aria-label="Scroll to latest post"
            onClick={() => scrollStreamToBottom(true)}
          >
            <ChevronsDown aria-hidden="true" />
          </button>
        )}
        {canPostToChannel(c) ? (
          <div className="channels-composer">
            <textarea
              ref={composerRef}
              value={draft}
              maxLength={CHANNEL_POST_MAX}
              rows={1}
              aria-label="Channel update"
              placeholder="Write an update…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void post()
              }}
            />
            <span className="channels-composer-count" aria-hidden="true">{draft.length}/{CHANNEL_POST_MAX}</span>
            <button type="button" className="channels-icon-btn" aria-label="Attach photo or video" disabled={uploading || sending} onClick={() => fileRef.current?.click()}>
              <Paperclip aria-hidden="true" />
            </button>
            <button
              type="button"
              className="channels-icon-btn"
              aria-label="Create poll"
              onClick={(e) => {
                pollOpenerRef.current = e.currentTarget
                setPollForm({ question: '', options: ['', ''], error: null, busy: false })
              }}
            >
              <BarChart3 aria-hidden="true" />
            </button>
            <button
              type="button"
              className="channels-send-btn"
              aria-label="Post update"
              disabled={sending || uploading || !draft.trim()}
              onClick={() => void post()}
            >
              <Send aria-hidden="true" />
            </button>
            <input ref={fileRef} type="file" accept="image/*,video/*" hidden aria-hidden="true" tabIndex={-1} onChange={(e) => { void handleFile(e.target.files?.[0]); e.target.value = '' }} />
          </div>
        ) : (
          <p className="channels-readonly">Only the owner and admins can post. You can react and vote in polls.</p>
        )}
        {dialogs}
      </section>
    )
  }

  /* ═══════════ HOME ═══════════ */
  const listForTab = tab === 'discover' ? groups.discover : tab === 'following' ? groups.following : groups.yours
  const mostFollowedIds = new Set(groups.mostFollowed.map((c) => c.id))
  const discoverRest = groups.discover.filter((c) => !mostFollowedIds.has(c.id))

  return (
    <section className="channels-panel kz29-panel" aria-label="Channels">
      <PanelHeader
        title="Channels"
        description="One-way updates from channels you follow"
        actions={<>
        <button
          type="button"
          className="channels-create-btn"
          onClick={(e) => openForm(blankForm(), e.currentTarget)}
        >
          <Plus aria-hidden="true" /> Create
        </button>
        <CloseButton label="Close channels" onClick={onClose} />
        </>}
      />

      <div className="channels-controls">
        <div className="channels-search">
          <Search aria-hidden="true" />
          <input
            value={query}
            aria-label="Search channels"
            placeholder="Search channels"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" aria-label="Clear search" onClick={() => setQuery('')}><X aria-hidden="true" /></button>
          )}
          <button
            type="button"
            aria-label="Sort A to Z"
            aria-pressed={sortAz}
            className={sortAz ? 'channels-sort-active' : ''}
            onClick={() => setSortAz((v) => !v)}
          >
            <SlidersHorizontal aria-hidden="true" />
          </button>
        </div>
        <div className="channels-segmented" role="group" aria-label="Channel views" {...swipeTabHandlers(TABS.findIndex((t) => t.id === tab), TABS.length, (i) => setTab(TABS[i].id))}>
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              aria-label={t.id === 'yours' ? 'Your channels' : `${t.label} channels`}
              className={tab === t.id ? 'channels-segment channels-segment-active' : 'channels-segment'}
              onClick={() => setTab(t.id)}
            >
              {t.label} <span>{groups.counts[t.id]}</span>
            </button>
          ))}
        </div>
        <div className="channels-category-row" role="group" aria-label="Channel categories">
          <button type="button" aria-pressed={category === null} className={category === null ? 'channels-chip channels-chip-active' : 'channels-chip'} onClick={() => setCategory(null)}>
            All categories
          </button>
          {CHANNEL_CATEGORIES.map((cat) => (
            <button key={cat.id} type="button" aria-pressed={category === cat.id} className={category === cat.id ? 'channels-chip channels-chip-active' : 'channels-chip'} onClick={() => setCategory(category === cat.id ? null : cat.id)}>
              {cat.label}
            </button>
          ))}
        </div>
        {searching && (
          <p className="channels-result-count" role="status">
            {groups.resultCount} {groups.resultCount === 1 ? 'channel' : 'channels'}
            {query.trim() ? ` matching “${query.trim()}”` : ''}
            {category ? ` in ${categoryLabel(category)}` : ''}
            {' '}· tab counts show totals
          </p>
        )}
      </div>

      {noticeBar}
      {refreshError && (
        <div className="channels-notice channels-notice-alert" role="alert">
          <span>Couldn’t refresh channels. Showing the last list.</span>
          <button type="button" onClick={() => void load(true)}>Try again</button>
        </div>
      )}

      <div className="channels-scroll" aria-busy={loading}>
        {loading ? (
          <div className="channels-skeleton" role="status" aria-label="Loading channels">
            {[0, 1, 2].map((i) => <div key={i}><span /><p><i /><i /></p></div>)}
          </div>
        ) : loadError ? (
          emptyState('Couldn’t load channels', 'Check your connection and try again.', (
            <button type="button" className="channels-primary-btn" onClick={() => void load()}>Try again</button>
          ))
        ) : channels.length === 0 ? (
          emptyState('No channels yet', 'Create the first channel and share one-way updates with followers.', (
            <button type="button" className="channels-primary-btn" onClick={(e) => openForm(blankForm(), e.currentTarget)}>Create a channel</button>
          ))
        ) : searching && listForTab.length === 0 ? (
          emptyState(
            'No channels match',
            query.trim() ? `Nothing matches “${query.trim()}” in ${TABS.find((t) => t.id === tab)?.label}.` : 'No channels in this category here yet.',
            <>
              <button type="button" className="channels-secondary-btn" onClick={() => { setQuery(''); setCategory(null) }}>Clear search</button>
              {query.trim() && (
                <button type="button" className="channels-primary-btn" onClick={(e) => openForm(blankForm(query.trim().slice(0, CHANNEL_NAME_MAX)), e.currentTarget)}>
                  Create “{query.trim().slice(0, 24)}”
                </button>
              )}
            </>,
          )
        ) : tab === 'discover' ? (
          groups.discover.length === 0 ? (
            emptyState('Nothing new to discover', 'You already follow or own every channel here.', (
              <button type="button" className="channels-primary-btn" onClick={() => setTab('following')}>See following</button>
            ))
          ) : (
            <div className="channels-sections">
              {groups.mostFollowed.length > 0 && (
                <section aria-labelledby="channels-most-followed">
                  <div className="channels-section-head">
                    <h2 id="channels-most-followed">Most followed</h2>
                    <span>By follower count</span>
                  </div>
                  <ul className="channels-card-list">{groups.mostFollowed.map(channelCard)}</ul>
                </section>
              )}
              {discoverRest.length > 0 && (
                <section aria-labelledby="channels-newest">
                  <div className="channels-section-head">
                    <h2 id="channels-newest">{sortAz ? 'All to discover, A–Z' : 'Newest first'}</h2>
                    <span>{discoverRest.length}</span>
                  </div>
                  <ul className="channels-card-list">{discoverRest.map(channelCard)}</ul>
                </section>
              )}
            </div>
          )
        ) : listForTab.length === 0 ? (
          tab === 'following'
            ? emptyState('You follow nothing yet', 'Follow a channel from Discover and its updates will live here.', (
                <button type="button" className="channels-primary-btn" onClick={() => setTab('discover')}>Explore channels</button>
              ))
            : emptyState('No channels of your own', 'Create a channel to post one-way updates to followers.', (
                <button type="button" className="channels-primary-btn" onClick={(e) => openForm(blankForm(), e.currentTarget)}>Create a channel</button>
              ))
        ) : (
          <ul className="channels-card-list">{listForTab.map(channelCard)}</ul>
        )}
      </div>
      {dialogs}
    </section>
  )
}
