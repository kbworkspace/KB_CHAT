import { useEffect, useMemo, useRef, useState } from 'react'
import { handleMenuKeyDown } from '../utils/menuKeyboard'
import { swipeTabHandlers } from '../utils/motion'
import { LongPressable } from './LongPressable'
import type { CSSProperties } from 'react'
import {
  BarChart3,
  Bell,
  BellOff,
  Check,
  ChevronRight,
  Forward,
  ImagePlus,
  MoreVertical,
  Paperclip,
  Pencil,
  Play,
  Plus,
  Radio,
  Search,
  Send,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react'
import { PollCard } from './PollPanel'
import { PanelHeader, BackButton, CloseButton, DialogHeader } from './PanelHeader'
import { channelApi, uploadApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { useToastStore } from '../store/toast'
import { useFocusTrap } from '../hooks/useDismiss'
import { compactPlural } from '../utils/format'
import {
  CHANNEL_CATEGORIES,
  CHANNEL_DESC_MAX,
  CHANNEL_NAME_MAX,
  CHANNEL_POST_MAX,
  categoryLabel,
  channelRole,
  extractChannelMedia,
  groupChannels,
  normalizeChannel,
  normalizeChannels,
  postHasMedia,
  postImages,
  postText,
  postVideos,
  validateChannelForm,
  validatePollForm,
  type Channel,
  type ChannelTab,
} from '../utils/channels'

/**
 * Channels — Phase 10 premium redesign.
 *
 * Backend truth: public discovery list with real follower/post counts;
 * only the owner posts or creates polls; owner/followers read, react,
 * and vote. No views, comments, admins, verified badges, notifications,
 * or trending ranking exist, so none are presented. Phase 17: mute is
 * stored on the server (channel.muted) so it syncs across devices;
 * channel notifications are not sent yet, and the copy says so.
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
  kind: 'deleteChannel' | 'deletePost' | 'deletePoll' | 'closePoll' | 'unfollow'
  postId?: number
  pollId?: number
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

export function ChannelsPanel({ onClose }: { onClose: () => void }) {
  const { user } = useAuthStore()
  const [channels, setChannels] = useState<ChannelWithMute[]>([])
  const [loading, setLoading] = useState(true)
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
  const [uploadingImage, setUploadingImage] = useState<'avatar' | 'cover' | null>(null)

  const loadSeq = useRef(0)
  const feedSeq = useRef(0)
  const openerIdRef = useRef<number | null>(null)
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)
  const formRef = useRef<HTMLDivElement | null>(null)
  const pollRef = useRef<HTMLDivElement | null>(null)
  const confirmRef = useRef<HTMLDivElement | null>(null)
  const formOpenerRef = useRef<HTMLElement | null>(null)
  const pollOpenerRef = useRef<HTMLElement | null>(null)
  const confirmOpenerRef = useRef<HTMLElement | null>(null)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const avatarFileRef = useRef<HTMLInputElement | null>(null)
  const coverFileRef = useRef<HTMLInputElement | null>(null)
  useFocusTrap(formRef, !!form)
  useFocusTrap(pollRef, !!pollForm)
  useFocusTrap(confirmRef, !!confirmState)

  const restoreFocus = (opener: HTMLElement | null) => {
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    })
  }

  const load = async (refresh = false) => {
    const seq = ++loadSeq.current
    if (!refresh) setLoading(true)
    try {
      const r = await channelApi.list()
      if (seq !== loadSeq.current) return
      if (r?.success) {
        // channel.muted comes from the API (server-side, syncs devices);
        // normalizeChannel does not carry it, so merge it back by id.
        const mutedById = new Map<number, boolean>(
          (Array.isArray(r.data) ? r.data : []).map((row: any) => [Number(row?.id), row?.muted === true]),
        )
        setChannels(normalizeChannels(r.data).map((c) => ({ ...c, muted: mutedById.get(c.id) === true })))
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
    if (!c.is_owner && !c.followed) return
    openerIdRef.current = c.id
    setOpenId(c.id)
    setDetailTab('posts')
    setMenuOpen(false)
    setReactFor(null)
    setPosts([])
    setPolls([])
    void loadFeed(c.id)
  }

  const backToList = () => {
    setOpenId(null)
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
      } else if (menuOpen) {
        e.preventDefault(); e.stopPropagation()
        setMenuOpen(false); restoreFocus(menuBtnRef.current)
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
  }, [confirmState, form, pollForm, menuOpen, reactFor, openId])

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
          ? 'Muted — syncs across your devices. Channel notifications are not sent yet.'
          : 'Unmuted — syncs across your devices.',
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
    if (!openChannel?.is_owner || sending) return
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

  const submitPoll = async () => {
    if (!openChannel?.is_owner || !pollForm || pollForm.busy) return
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
    const canOpen = c.is_owner || c.followed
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
              aria-label={`Open ${c.name}`}
              onClick={() => open(c)}
            >
              {avatar(c, 'md')}
              <span className="channels-card-text">
                <span className="channels-card-title"><span>{c.name}</span>{rolePill(c)}</span>
                {c.description && <span className="channels-card-desc">{c.description}</span>}
                <span className="channels-card-meta">{metaLine(c)}</span>
              </span>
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
              {form.error || (!form.name.trim() ? 'Add a name to continue.' : 'Only you can post. Anyone can discover and follow.')}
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
    const dayGroups: { label: string; items: typeof visibleFeed }[] = []
    for (const item of visibleFeed) {
      const label = fmtDay(item.at)
      const last = dayGroups[dayGroups.length - 1]
      if (last && last.label === label) last.items.push(item)
      else dayGroups.push({ label, items: [item] })
    }

    const renderPost = (p: any) => {
      const imgs = postImages(p.content || '')
      const vids = postVideos(p.content || '')
      const text = postText(p.content || '')
      return (
        <article key={p.id} className="channels-post">
          <header>
            {avatar(c, 'sm')}
            <span>
              <strong>{c.name}</strong>
              <small>{fmtTime(p.created_at)}</small>
            </span>
            {c.is_owner && (
              <button
                type="button"
                className="channels-icon-btn"
                aria-label="Delete post"
                onClick={(e) => openConfirm({ kind: 'deletePost', postId: p.id, error: null, busy: false }, e.currentTarget)}
              >
                <Trash2 aria-hidden="true" />
              </button>
            )}
          </header>
          {text && <p className="channels-post-text">{text}</p>}
          {imgs.map((u) => (
            <a key={u} href={u} target="_blank" rel="noreferrer" className="channels-post-media" aria-label="Open full image">
              <img src={u} alt="" loading="lazy" decoding="async" />
            </a>
          ))}
          {vids.map((u) => (
            <video key={u} src={u} controls playsInline preload="metadata" className="channels-post-video" />
          ))}
          <footer>
            <button
              type="button"
              className="channels-reaction-btn"
              aria-label="React to post"
              aria-expanded={reactFor === p.id}
              onClick={() => setReactFor((cur) => (cur === p.id ? null : p.id))}
            >
              <span aria-hidden="true">❤️</span> React
            </button>
            {(p.reactions || []).map((r: any) => (
              <button
                key={r.emoji}
                type="button"
                className={r.mine ? 'channels-reaction-btn channels-reaction-mine' : 'channels-reaction-btn'}
                aria-label={`${r.mine ? 'Remove' : 'Add'} ${r.emoji} reaction`}
                aria-pressed={!!r.mine}
                onClick={() => void reactPost(p, r.emoji)}
              >
                <span aria-hidden="true">{r.emoji}</span> {r.count}
              </button>
            ))}
            <button type="button" className="channels-reaction-btn" aria-label="Share post" onClick={() => void sharePost(p)}>
              <Forward aria-hidden="true" /> Share
            </button>
          </footer>
          {reactFor === p.id && (
            <div className="channels-react-row" role="group" aria-label="Choose a reaction">
              {REACT_EMOJIS.map((emoji) => {
                const mine = (p.reactions || []).some((r: any) => r.emoji === emoji && r.mine)
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={`React ${emoji}`}
                    aria-pressed={mine}
                    className={mine ? 'channels-react-choice channels-react-choice-active' : 'channels-react-choice'}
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
      <section className="channels-panel" aria-label={`Channel ${c.name}`}>
        <PanelHeader
          title={c.name}
          description="Channel"
          leading={<BackButton label="Back to channels" onClick={backToList} />}
          actions={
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
                  {c.is_owner && (
                    <button type="button" role="menuitem" onClick={(e) => openForm(editForm(c), menuBtnRef.current)}>
                      <Pencil aria-hidden="true" /> Edit channel
                    </button>
                  )}
                  {!c.is_owner && (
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
          }
        />

        {noticeBar}
        <div className="channels-scroll">
          <div className="channels-hero channels-hero-compact">
            {c.cover_url && <img className="channels-cover" src={c.cover_url} alt="" />}
            <div className="channels-hero-main">
              {avatar(c, 'lg')}
              <div className="channels-hero-text">
                <h1>{c.name}</h1>
                <p>{metaLine(c)}{c.created_at ? ` · Created ${fmtDate(c.created_at)}` : ''}</p>
              </div>
              {rolePill(c)}
            </div>
            {c.description && <p className="channels-hero-desc">{c.description}</p>}
            <div className="channels-hero-actions">
              {c.is_owner ? (
                <button type="button" className="channels-secondary-btn" onClick={(e) => openForm(editForm(c), e.currentTarget)}>
                  <Pencil aria-hidden="true" /> Edit channel
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="channels-secondary-btn"
                    aria-pressed={c.muted}
                    aria-label={c.muted ? 'Unmute channel' : 'Mute channel'}
                    disabled={busyMuteId === c.id}
                    onClick={() => void toggleMute(c.id)}
                  >
                    {c.muted ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}
                    {c.muted ? 'Muted' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    className="channels-secondary-btn"
                    onClick={(e) => openConfirm({ kind: 'unfollow', error: null, busy: false }, e.currentTarget)}
                  >
                    <Check aria-hidden="true" /> Following
                  </button>
                </>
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
                onClick={() => setDetailTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel" id={`channel-panel-${detailTab}`} aria-labelledby={`channel-tab-${detailTab}`}>
            {detailTab === 'about' ? (
              <div className="channels-about">
                <h2>About</h2>
                <p>{c.description || 'No description yet.'}</p>
                <dl>
                  <div><dt>Your role</dt><dd>{c.is_owner ? 'Owner — only you can post' : 'Follower — you can read, react, and vote'}</dd></div>
                  <div><dt>Followers</dt><dd>{c.follower_count}</dd></div>
                  <div><dt>Posts</dt><dd>{c.post_count}</dd></div>
                  {categoryLabel(c.category) && <div><dt>Category</dt><dd>{categoryLabel(c.category)}</dd></div>}
                  {c.created_at && <div><dt>Created</dt><dd>{fmtDate(c.created_at)}</dd></div>}
                  <div><dt>Visibility</dt><dd>Public — anyone can discover and follow. Posts are visible to the owner and followers.</dd></div>
                  {!c.is_owner && (
                    <div><dt>Mute</dt><dd>{c.muted ? 'Muted' : 'Not muted'} — syncs across your devices. Channel notifications are not sent yet.</dd></div>
                  )}
                </dl>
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
              emptyState(
                'No posts yet',
                c.is_owner ? 'Share the first update with your followers.' : 'New updates will appear here.',
                c.is_owner && detailTab === 'posts' ? (
                  <button type="button" className="channels-primary-btn" onClick={() => composerRef.current?.focus()}>Write a post</button>
                ) : undefined,
              )
            ) : (
              dayGroups.map((g) => (
                <div key={g.label} className="channels-day">
                  <h2 className="channels-day-label">{g.label}</h2>
                  <div className="channels-feed">
                    {g.items.map((item) =>
                      item.kind === 'poll' ? (
                        <article key={`poll-${item.pl.id}`} className="channels-post">
                          <header>
                            {avatar(c, 'sm')}
                            <span>
                              <strong>{c.name}</strong>
                              <small>Poll · {fmtTime(item.pl.created_at)}</small>
                            </span>
                          </header>
                          <PollCard
                            poll={item.pl}
                            userId={user?.id}
                            onVote={(id, opts) => void votePoll(id, opts)}
                            onDelete={(id) => openConfirm({ kind: 'deletePoll', pollId: id, error: null, busy: false }, document.activeElement as HTMLElement)}
                            onClosePoll={c.is_owner ? (id) => openConfirm({ kind: 'closePoll', pollId: id, error: null, busy: false }, document.activeElement as HTMLElement) : undefined}
                          />
                        </article>
                      ) : renderPost(item.p),
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {c.is_owner ? (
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
          <p className="channels-readonly">Only the channel owner can post. You can react and vote in polls.</p>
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
    <section className="channels-panel" aria-label="Channels">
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
