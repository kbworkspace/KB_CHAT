import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  Plus,
  Send,
  Trash2,
  X,
  Check,
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  BellOff,
  Bell,
  Link2,
  MoreVertical,
  MoreHorizontal,
  Search,
  SlidersHorizontal,
  Paperclip,
  Mic,
  Forward,
  ChevronRight,
  Sparkles,
  Flame,
  Compass,
  Pencil,
  Users,
  Star,
  Zap,
  Crown,
  Gamepad2,
  Palette,
  Cpu,
  Music,
  Code2,
  LayoutGrid,
  Rocket,
  Calendar,
  MessageSquare,
  BarChart3,
} from 'lucide-react'
import { PollCard } from './PollPanel'
import { channelApi, uploadApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'
import { compact, compactPlural } from '../utils/format'

/**
 * Channels — discovery-first creator experience.
 * Discover (Featured / Trending / All + search) → Follow → Consume.
 * Same backend, same flows — new presentation only.
 */

const COVERS: [string, string][] = [
  ['#6658b8', '#3d7f96'],
  ['#7d5aa6', '#a65d7d'],
  ['#3d7ca6', '#5d63a8'],
  ['#a84a5e', '#a87a3d'],
  ['#3d8a6d', '#3d7f96'],
  ['#6d5aa8', '#a65d7d'],
  ['#3d7f96', '#4a6fa5'],
  ['#a87a3d', '#a84a4a'],
]

// Customizable channel identity: logo emoji + image cover themes (sample mathiri).
// cover_theme stores the theme id; avatar_url / cover_url store uploads.
// category: tech/gaming/design/ai/music; avatar_theme: av-0..7 gradient.
const CHANNEL_ICONS = ['🚀', '🔥', '⭐', '💜', '🌊', '🌿', '🎮', '💻', '🎨', '🤖', '🎵', '⚽', '📚', '🎓', '🎬', '📱', '💼', '🏋️', '🍔', '✈️', '💰', '🌙', '☀️', '🌈', '🔔', '📌', '❤️', '👍', '🎉', '📢', '💡', '🎓']
const CHANNEL_THEMES = [
  { id: 'neon-peaks', name: 'Neon Peaks', url: 'https://images.unsplash.com/photo-1519681393784-d120267933ba?w=800&q=80&auto=format&fit=crop' },
  { id: 'purple-dusk', name: 'Purple Dusk', url: 'https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?w=800&q=80&auto=format&fit=crop' },
  { id: 'emerald-forest', name: 'Emerald Forest', url: 'https://images.unsplash.com/photo-1441974231531-c6227db76b6e?w=800&q=80&auto=format&fit=crop' },
  { id: 'alpine-lake', name: 'Alpine Lake', url: 'https://images.unsplash.com/photo-1506905925346-21bda4d32df4?w=800&q=80&auto=format&fit=crop' },
  { id: 'golden-valley', name: 'Golden Valley', url: 'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=800&q=80&auto=format&fit=crop' },
  { id: 'ocean-wave', name: 'Ocean Wave', url: 'https://images.unsplash.com/photo-1518837695005-2083093ee35b?w=800&q=80&auto=format&fit=crop' },
  { id: 'misty-hills', name: 'Misty Hills', url: 'https://images.unsplash.com/photo-1472214103451-9374bd1c798e?w=800&q=80&auto=format&fit=crop' },
  { id: 'tropical-beach', name: 'Tropical Beach', url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800&q=80&auto=format&fit=crop' },
  { id: 'code-desk', name: 'Code Desk', url: 'https://images.unsplash.com/photo-1555066931-4365d14bab8c?w=800&q=80&auto=format&fit=crop' },
  { id: 'neon-arcade', name: 'Neon Arcade', url: 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?w=800&q=80&auto=format&fit=crop' },
  { id: 'color-art', name: 'Color Art', url: 'https://images.unsplash.com/photo-1547891654-e66ed7ebb968?w=800&q=80&auto=format&fit=crop' },
  { id: 'matrix', name: 'Matrix', url: 'https://images.unsplash.com/photo-1526374965328-7f61d4dc18c5?w=800&q=80&auto=format&fit=crop' },
  { id: 'concert', name: 'Concert', url: 'https://images.unsplash.com/photo-1493225457124-a3eb161ffa5f?w=800&q=80&auto=format&fit=crop' },
  { id: 'sunset-lake', name: 'Sunset Lake', url: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?w=800&q=80&auto=format&fit=crop' },
  { id: 'sun-forest', name: 'Sun Forest', url: 'https://images.unsplash.com/photo-1447752875215-b2761acb3c5d?w=800&q=80&auto=format&fit=crop' },
  { id: 'city-night', name: 'City Night', url: 'https://images.unsplash.com/photo-1514565131-fce0801e5785?w=800&q=80&auto=format&fit=crop' },
]
// Inbuilt logo styles (offline gradients) for channel logo.
const AVATAR_THEMES = [
  { id: 'av-0', c1: '#6658b8', c2: '#3d7f96' },
  { id: 'av-1', c1: '#7d5aa6', c2: '#a65d7d' },
  { id: 'av-2', c1: '#3d7ca6', c2: '#5d63a8' },
  { id: 'av-3', c1: '#a84a5e', c2: '#a87a3d' },
  { id: 'av-4', c1: '#3d8a6d', c2: '#3d7f96' },
  { id: 'av-5', c1: '#6d5aa8', c2: '#a65d7d' },
  { id: 'av-6', c1: '#3d7f96', c2: '#4a6fa5' },
  { id: 'av-7', c1: '#a87a3d', c2: '#a84a4a' },
]
// One-tap logo+cover sample templates.
const LOGO_TEMPLATES = [
  { name: 'Rocket Neon', icon: '🚀', cover: 'neon-peaks', avatar: 'av-0' },
  { name: 'Gamer', icon: '🎮', cover: 'neon-arcade', avatar: 'av-2' },
  { name: 'Coder', icon: '💻', cover: 'code-desk', avatar: 'av-6' },
  { name: 'Artist', icon: '🎨', cover: 'color-art', avatar: 'av-1' },
  { name: 'Music', icon: '🎵', cover: 'concert', avatar: 'av-3' },
  { name: 'Nature', icon: '🌿', cover: 'emerald-forest', avatar: 'av-4' },
]
// Emoji → category auto-map (icon pick se category suggest).
const ICON_CATEGORY: Record<string, string> = {
  '💻': 'tech', '🎮': 'gaming', '🎨': 'design', '🤖': 'ai', '🎵': 'music',
  '⚽': 'gaming', '🏋️': 'gaming', '📚': 'tech', '🎓': 'tech', '🎬': 'design',
  '📱': 'tech', '💼': 'tech',
}

const MUTE_KEY = 'kb_channel_muted'

const CATEGORIES = [
  { id: 'tech', label: 'Technology', icon: Code2, emoji: '💻', color: '#d8a7bd', keys: ['tech', 'code', 'software', 'computer', 'programming', 'coding', 'developer'] },
  { id: 'gaming', label: 'Gaming', icon: Gamepad2, emoji: '🎮', color: '#9fc6d4', keys: ['game', 'gaming', 'play', 'esport', 'arcade'] },
  { id: 'design', label: 'Design', icon: Palette, emoji: '🎨', color: '#d8a7bd', keys: ['design', 'art', 'creative', 'ui', 'photo'] },
  { id: 'ai', label: 'AI & Tools', icon: Cpu, emoji: '🤖', color: '#9fc6d4', keys: ['ai', 'tool', 'bot', 'gpt', 'machine'] },
  { id: 'music', label: 'Music', icon: Music, emoji: '🎵', color: '#d9b48f', keys: ['music', 'song', 'audio', 'dj', 'band'] },
]

const HERO_IMG = 'https://images.unsplash.com/photo-1519681393784-d120267933ba?w=1200&q=80&auto=format&fit=crop'

function readMuted(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(MUTE_KEY)
    const m = raw ? JSON.parse(raw) : {}
    return m && typeof m === 'object' ? m : {}
  } catch {
    return {}
  }
}

export function ChannelsPanel({ onClose }: { onClose: () => void }) {
  const [channels, setChannels] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [tab, setTab] = useState<'discover' | 'following' | 'all'>('discover')
  const [query, setQuery] = useState('')
  const [activeCat, setActiveCat] = useState<string | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const [profileTab, setProfileTab] = useState<'posts' | 'media' | 'about'>('posts')
  const [posts, setPosts] = useState<any[]>([])
  const [postsLoading, setPostsLoading] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [showJump, setShowJump] = useState(false)
  const [mutedMap, setMutedMap] = useState<Record<string, boolean>>(readMuted)
  // Open reaction picker post id (null = closed). Channels are
  // broadcast-only: no replies, reactions only.
  const [reactFor, setReactFor] = useState<number | null>(null)
  // Channel polls (owner creates, followers vote).
  const [polls, setPolls] = useState<any[]>([])
  const [pollForm, setPollForm] = useState<null | { question: string; options: string[] }>(null)
  const [creatingPoll, setCreatingPoll] = useState(false)
  // Per-card action sheet (the 3-dot button must do something).
  const [cardMenu, setCardMenu] = useState<any | null>(null)
  // A–Z sort toggle for directory lists (filter button).
  const [sortAz, setSortAz] = useState(false)
  // Create wizard — everything customizable: name, desc, logo emoji, logo style, category, cover.
  const [wizard, setWizard] = useState<null | { step: number; name: string; desc: string; icon: string; cover_theme: string; avatar_url: string; cover_url: string; category: string; avatar_theme: string }>(null)
  const [creating, setCreating] = useState(false)
  // Owner edit dialog (PATCH): preloaded from the open channel — all fields editable.
  const [edit, setEdit] = useState<null | { name: string; desc: string; icon: string; cover_theme: string; avatar_url: string; cover_url: string; category: string; avatar_theme: string }>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  useEscapeKey(() => { if (edit && !savingEdit) setEdit(null) }, !!edit)
  const editDialogRef = useRef<HTMLDivElement>(null)
  const pollDialogRef = useRef<HTMLDivElement>(null)
  const cardMenuRef = useRef<HTMLDivElement>(null)
  const wizardRef = useRef<HTMLDivElement>(null)
  useFocusTrap(editDialogRef, !!edit)
  useFocusTrap(pollDialogRef, !!pollForm)
  useFocusTrap(cardMenuRef, !!cardMenu)
  useFocusTrap(wizardRef, !!wizard)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const feedRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  // Trending row: genuine horizontal scrolling for touch, mouse-drag and
  // keyboard. Mouse drag used to select card text instead of scrolling.
  const cardRowRef = useRef<HTMLDivElement>(null)
  const cardDrag = useRef<{ x: number; left: number; moved: boolean } | null>(null)
  const suppressCardClick = useRef(false)
  const onCardRowPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return
    const row = cardRowRef.current
    if (!row) return
    cardDrag.current = { x: e.clientX, left: row.scrollLeft, moved: false }
  }
  const onCardRowPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = cardDrag.current
    const row = cardRowRef.current
    if (!drag || !row) return
    const dx = e.clientX - drag.x
    if (!drag.moved && Math.abs(dx) > 6) {
      drag.moved = true
      row.setPointerCapture?.(e.pointerId)
    }
    if (drag.moved) row.scrollLeft = drag.left - dx
  }
  const endCardDrag = () => {
    if (cardDrag.current?.moved) suppressCardClick.current = true
    cardDrag.current = null
  }
  const onCardRowClickCapture = (e: React.MouseEvent) => {
    if (suppressCardClick.current) {
      suppressCardClick.current = false
      e.preventDefault()
      e.stopPropagation()
    }
  }
  const onCardRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const row = cardRowRef.current
    if (!row) return
    const step = Math.max(180, Math.round(row.clientWidth * 0.72))
    if (e.key === 'ArrowRight') { e.preventDefault(); row.scrollBy({ left: step, behavior: 'smooth' }) }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); row.scrollBy({ left: -step, behavior: 'smooth' }) }
    else if (e.key === 'Home') { e.preventDefault(); row.scrollTo({ left: 0, behavior: 'smooth' }) }
    else if (e.key === 'End') { e.preventDefault(); row.scrollTo({ left: row.scrollWidth, behavior: 'smooth' }) }
  }

  const fieldStyle = {
    background: 'rgba(20,20,42,0.9)',
    borderColor: 'rgba(255,255,255,0.12)',
    color: '#f0f0ff',
    caretColor: '#f0f0ff',
  } as const

  const focusComposer = () => {
    composerRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    setTimeout(() => composerRef.current?.focus({ preventScroll: true }), 250)
  }

  const autogrow = (el: HTMLTextAreaElement | null) => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 128) + 'px'
  }

  // Collapse the composer once React commits a cleared draft. A direct
  // reset inside post() measures the stale pre-commit DOM under
  // concurrent rendering, leaving the box stuck tall.
  useEffect(() => {
    if (draft === '') autogrow(composerRef.current)
  }, [draft])

  const load = () => {
    setLoading(true)
    setLoadError(false)
    channelApi
      .list()
      .then((r: any) => {
        if (r?.success) setChannels(r.data || [])
        else setLoadError(true)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const toggleMute = (id: number) => {
    setMutedMap((m) => {
      const next = { ...m, [id]: !m[id] }
      if (!next[id]) delete next[id]
      try {
        localStorage.setItem(MUTE_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }

  const refreshOne = async (id: number) => {
    try {
      const r = await channelApi.list()
      if (r?.success) {
        const found = (r.data || []).find((c: any) => c.id === id)
        if (found) setChannels((l) => l.map((x) => (x.id === id ? found : x)))
      }
    } catch {}
  }

  const create = async () => {
    const name = (wizard?.name || '').trim()
    if (!name) return setMsg('Name your channel first')
    setCreating(true)
    try {
      const r = await channelApi.create({
        name,
        description: (wizard?.desc || '').trim() || undefined,
        icon: wizard?.icon?.trim() || undefined,
        cover_theme: wizard?.cover_theme?.trim() || undefined,
        avatar_url: wizard?.avatar_url?.trim() || undefined,
        cover_url: wizard?.cover_url?.trim() || undefined,
        category: wizard?.category?.trim() || undefined,
        avatar_theme: wizard?.avatar_theme?.trim() || undefined,
      })
      if (r?.success) {
        setChannels((l) => [r.data, ...l])
        setWizard(null)
        setMsg('Channel created')
        setTab('following')
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    } finally {
      setCreating(false)
    }
  }

  const remove = async (id: number) => {
    if (!confirm('Delete this channel? Its posts go with it.')) return
    try {
      await channelApi.remove(id)
      setChannels((l) => l.filter((x) => x.id !== id))
      if (openId === id) {
        setOpenId(null)
        setPosts([])
      }
    } catch (e: any) {
      setMsg(e.response?.data?.message || 'Failed')
    }
    setMenuOpen(false)
  }

  const saveEdit = async () => {
    if (!openChannel || !edit || savingEdit) return
    const name = edit.name.trim()
    if (!name) {
      setEditError('Channel name is required')
      return
    }
    setSavingEdit(true)
    setEditError(null)
    try {
      const r = await channelApi.update(openChannel.id, {
        name,
        description: edit.desc.trim() ? edit.desc.trim() : null,
        icon: edit.icon.trim() ? edit.icon.trim() : null,
        cover_theme: edit.cover_theme.trim() ? edit.cover_theme.trim() : null,
        avatar_url: edit.avatar_url.trim() ? edit.avatar_url.trim() : null,
        cover_url: edit.cover_url.trim() ? edit.cover_url.trim() : null,
        category: edit.category.trim() ? edit.category.trim() : null,
        avatar_theme: edit.avatar_theme.trim() ? edit.avatar_theme.trim() : null,
      })
      if (r?.success && r.data) {
        // Server returns the full channel dict: swap it in place so the
        // header, rows, counts, and follow state update immediately.
        setChannels((l) => l.map((x) => (x.id === openChannel.id ? r.data : x)))
        setEdit(null)
        setMsg('Channel updated')
      } else {
        setEditError(r?.message || 'Failed')
      }
    } catch (e: any) {
      setEditError(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    } finally {
      setSavingEdit(false)
    }
  }

  const follow = async (id: number, on: boolean) => {
    try {
      const r = on ? await channelApi.follow(id) : await channelApi.unfollow(id)
      if (r?.success) {
        setChannels((l) => l.map((x) => (x.id === id ? r.data : x)))
        if (!on && openId === id) {
          setOpenId(null)
          setPosts([])
        }
      }
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
    setMenuOpen(false)
  }

  const open = async (c: any) => {
    if (!(c.followed || c.is_owner)) return
    setOpenId(c.id)
    setProfileTab('posts')
    setMenuOpen(false)
    setShowJump(false)
    setPostsLoading(true)
    try {
      const [pr, pl] = await Promise.all([
        channelApi.posts(c.id),
        channelApi.polls(c.id).catch(() => null),
      ])
      if (pr?.success) {
        setPosts(pr.data || [])
        requestAnimationFrame(() => scrollFeedToBottom(false))
      } else setMsg(pr?.message || 'Failed to load posts')
      if (pl?.success) setPolls(pl.data || [])
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed to load posts')
    } finally {
      setPostsLoading(false)
    }
  }

  // Locked cards/rows: tap follows first, then opens — never a dead tap.
  const tapCard = async (c: any) => {
    if (c.followed || c.is_owner) return open(c)
    try {
      const r = await channelApi.follow(c.id)
      if (r?.success) {
        setChannels((l) => l.map((x) => (x.id === c.id ? r.data : x)))
        setMsg('Following — welcome in')
        await open({ ...r.data })
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
  }

  const backToList = () => {
    setOpenId(null)
    setPosts([])
    setPolls([])
    setDraft('')
    setReactFor(null)
    setPollForm(null)
  }

  const post = async (id: number, contentOverride?: string) => {
    const content = (contentOverride ?? draft).trim()
    if (!content || sending) return
    setSending(true)
    try {
      const r = await channelApi.post(id, content)
      if (r?.success) {
        setPosts((p) => [...p, r.data])
        setDraft('')
        setReactFor(null)
        refreshOne(id)
        requestAnimationFrame(() => scrollFeedToBottom(true))
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    } finally {
      setSending(false)
    }
  }

  // Must match backend MAX_UPLOAD_SIZE_MB (15) so phone users get an
  // instant answer instead of a failed upload.
  const MAX_UPLOAD_BYTES = 15 * 1024 * 1024

  const handleFile = async (f: File | undefined) => {
    if (!f || !openChannel || uploading) return
    if (f.size > MAX_UPLOAD_BYTES) {
      setMsg(`File too large (${(f.size / 1048576).toFixed(1)}MB) — max 15MB. Trim or compress it first.`)
      if (fileRef.current) fileRef.current.value = ''
      return
    }
    setUploading(true)
    try {
      const r: any = await uploadApi.upload(f)
      const url = r?.data?.cloudinary_url || r?.data?.url
      if (!url) {
        setMsg('Upload unavailable — paste an image link instead')
        return
      }
      const caption = draft.trim()
      await post(openChannel.id, caption ? `${caption}\n${url}` : url)
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Upload failed')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const forwardPost = async (p: any) => {
    const text = postText(p)
    try {
      if (navigator.share) {
        await navigator.share({ title: openChannel?.name || 'Channel post', text })
      } else {
        await navigator.clipboard.writeText(text)
        setMsg('Post copied — share it anywhere')
      }
    } catch {
      /* user cancelled share */
    }
  }

  const deletePost = async (p: any) => {
    if (!openChannel?.is_owner) return
    if (!confirm('Delete this post?')) return
    try {
      const r = await channelApi.deletePost(openChannel.id, p.id)
      if (r?.success) {
        setPosts((list) => list.filter((x: any) => x.id !== p.id))
        refreshOne(openChannel.id)
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
  }

  const reactPost = async (p: any, emoji: string) => {
    if (!openChannel) return
    try {
      const r = await channelApi.reactPost(openChannel.id, p.id, emoji)
      if (r?.success && r.data) {
        const reactions = r.data.reactions || []
        setPosts((list) => list.map((x: any) => (x.id === p.id ? { ...x, reactions } : x)))
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
  }

  const copyChannelLink = async (c: any) => {
    if (!c) return
    const link = `${window.location.origin}/chat#channel-${c.id}`
    try {
      await navigator.clipboard.writeText(link)
      setMsg('Channel link copied')
    } catch {
      setMsg(link)
    }
    setCardMenu(null)
  }

  const createPoll = async () => {
    if (!openChannel?.is_owner || creatingPoll) return
    const question = (pollForm?.question || '').trim()
    const options = (pollForm?.options || []).map((o) => o.trim()).filter(Boolean)
    if (!question || options.length < 2) {
      setMsg('Poll needs a question + at least 2 options')
      return
    }
    setCreatingPoll(true)
    try {
      const r = await channelApi.createPoll(openChannel.id, { question, options })
      if (r?.success && r.data) {
        setPolls((l) => [r.data, ...l])
        setPollForm(null)
        setMsg('Poll posted')
        requestAnimationFrame(() => scrollFeedToBottom(true))
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    } finally {
      setCreatingPoll(false)
    }
  }

  const votePoll = async (pollId: number, opts: number[]) => {
    if (!openChannel) return
    try {
      const r = await channelApi.votePoll(openChannel.id, pollId, opts)
      if (r?.success && r.data) {
        setPolls((l) => l.map((x: any) => (x.id === pollId ? r.data : x)))
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
  }

  const closePoll = async (pollId: number) => {
    if (!openChannel?.is_owner) return
    if (!confirm('Close this poll? No more votes will be accepted.')) return
    try {
      const r = await channelApi.closePoll(openChannel.id, pollId)
      if (r?.success && r.data) {
        setPolls((l) => l.map((x: any) => (x.id === pollId ? r.data : x)))
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
  }

  const deletePoll = async (pollId: number) => {
    if (!openChannel?.is_owner) return
    if (!confirm('Delete this poll?')) return
    try {
      const r = await channelApi.deletePoll(openChannel.id, pollId)
      if (r?.success) {
        setPolls((l) => l.filter((x: any) => x.id !== pollId))
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    }
  }

  const copyInviteLink = async () => {
    const link = `${window.location.origin}/chat#channel-${openChannel?.id}`
    try {
      await navigator.clipboard.writeText(link)
      setMsg('Channel link copied')
    } catch {
      setMsg(link)
    }
    setMenuOpen(false)
  }

  const scrollFeedToBottom = (smooth: boolean) => {
    const el = feedRef.current
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }

  const onFeedScroll = () => {
    const el = feedRef.current
    if (!el) return
    setShowJump(el.scrollHeight - el.scrollTop - el.clientHeight > 320)
  }

  const openChannel = channels.find((c) => c.id === openId)

  const avatarLetter = (n: string) => (n || '?')[0].toUpperCase()

  const coverOf = (id: number) => COVERS[Math.abs(id) % COVERS.length]

  // Image cover wins: custom upload > picked image theme > inbuilt art > id-based image fallback.
  // Plain gradients are never the default — only images (sample mathiri) unless user picks inbuilt art.
  const coverImageOf = (c: any): string => {
    if (c?.cover_url?.trim()) return c.cover_url.trim()
    if (c?.cover_theme) {
      const t = CHANNEL_THEMES.find((t) => t.id === c.cover_theme)
      if (t) return t.url
    }
    // Legacy ids like 'violet-cyan' (old gradient themes) fall back to images by id.
    return CHANNEL_THEMES[Math.abs(c?.id ?? 0) % CHANNEL_THEMES.length].url
  }

  // Inbuilt art themes (offline gradients) — ids art-0..7.
  const artOf = (id: string): [string, string] | null => {
    const m = /^art-(\d+)$/.exec(id || '')
    if (!m) return null
    return COVERS[Number(m[1]) % COVERS.length]
  }

  // Full cover style: upload / photo theme / inbuilt art gradient.
  const coverStyleOf = (c: any): CSSProperties => {
    if (c?.cover_url?.trim()) return { backgroundImage: `url(${c.cover_url.trim()})`, backgroundSize: 'cover', backgroundPosition: 'center' }
    if (c?.cover_theme) {
      const t = CHANNEL_THEMES.find((t) => t.id === c.cover_theme)
      if (t) return { backgroundImage: `url(${t.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
      const g = artOf(c.cover_theme)
      if (g) return { background: `linear-gradient(120deg, ${g[0]}, ${g[1]})` }
    }
    return { backgroundImage: `url(${CHANNEL_THEMES[Math.abs(c?.id ?? 0) % CHANNEL_THEMES.length].url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
  }

  // Inbuilt avatar gradient by id (logo background always inbuilt, no network).
  // avatar_theme (av-0..7) wins; otherwise id-based fallback.
  const avatarStyleOf = (c: any): CSSProperties => {
    if (c?.avatar_theme) {
      const t = AVATAR_THEMES.find((t) => t.id === c.avatar_theme)
      if (t) return { background: `linear-gradient(135deg, ${t.c1}, ${t.c2})` }
    }
    const [a1, a2] = coverOf(c?.id ?? 0)
    return { background: `linear-gradient(135deg, ${a1}, ${a2})` }
  }

  // Category of a channel: stored value wins, else keyword guess for old channels.
  const categoryOf = (c: any): string => {
    if (c?.category && CATEGORIES.some((k) => k.id === c.category)) return c.category
    const text = `${c?.name || ''} ${c?.description || ''}`.toLowerCase()
    for (const k of CATEGORIES) {
      if (k.keys.some((w) => text.includes(w))) return k.id
    }
    return ''
  }

  const matchesCat = (c: any, catId: string | null): boolean => {
    if (!catId) return true
    if ((c?.category || '') === catId) return true
    // Old channels without stored category still filter by keywords.
    if (!c?.category) return categoryOf(c) === catId
    return false
  }

  const sortList = (list: any[]) =>
    sortAz ? [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '')) : list

  // Tint for borders/shadows derived from the id-based gradient (avatar stays gradient).
  const coverOfChannel = (c: any): [string, string] => coverOf(c?.id ?? 0)

  const channelIcon = (c: any): string => (c?.icon || '').trim()

  const uploadChannelImage = async (f: File | undefined, target: 'avatar' | 'cover') => {
    if (!f || uploadingAvatar) return
    setUploadingAvatar(true)
    try {
      const r: any = await uploadApi.upload(f)
      const url = r?.data?.cloudinary_url || r?.data?.url
      if (!url) {
        setMsg('Upload unavailable — try again')
        return
      }
      if (edit) setEdit({ ...edit, ...(target === 'avatar' ? { avatar_url: url } : { cover_url: url }) })
      else if (wizard) setWizard({ ...wizard, ...(target === 'avatar' ? { avatar_url: url } : { cover_url: url }) })
    } catch (e: any) {
      setMsg(e.response?.data?.message || 'Upload failed')
    } finally {
      setUploadingAvatar(false)
    }
  }

  const asDate = (iso?: string) => {
    if (!iso) return null
    const normalized = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`
    const d = new Date(normalized)
    return isNaN(d.getTime()) ? null : d
  }

  const fmtDatePill = (iso?: string) => {
    const d = asDate(iso)
    if (!d) return ''
    return d
      .toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
      .toUpperCase()
  }

  const fmtPostTime = (iso?: string) => {
    const d = asDate(iso)
    if (!d) return ''
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }

  const fmtDate = (iso?: string) => {
    const d = asDate(iso)
    if (!d) return ''
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  }

  const URL_RE = /(https?:\/\/[^\s)]+)/gi
  // Extension match must tolerate query/hash suffixes AND doubled
  // extensions from older uploads (e.g. ".mp4.mp4").
  const IMAGE_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp|avif)(\?|#|$)/i
  const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v)(\?|#|$)/i
  // Cloudinary delivery URLs always carry /image/upload/ or
  // /video/upload/ — classify by path first so uploads render even
  // when the extension form is unusual.
  const isVideoUrl = (u: string) => /\/video\/upload\//i.test(u) || VIDEO_EXT_RE.test(u)
  const isImageUrl = (u: string) => !isVideoUrl(u) && (/\/image\/upload\//i.test(u) || IMAGE_EXT_RE.test(u))

  const postUrls = (content: string): string[] => {
    if (!content) return []
    const m = content.match(URL_RE)
    return m ? [...new Set(m)] : []
  }

  const postImages = (content: string): string[] => postUrls(content).filter(isImageUrl)

  const postVideos = (content: string): string[] => postUrls(content).filter(isVideoUrl)

  const postText = (p: any): string => {
    const content: string = p?.content || ''
    const media = [...postImages(content), ...postVideos(content)]
    let text = content
    for (const u of media) text = text.split(u).join('').trim()
    text = text.replace(/\n{3,}/g, '\n\n').trim()
    // Stray leftover like ".jpg" when only a fragment remained.
    if (/^\.\w{2,5}$/.test(text)) return ''
    return text || (media.length ? '' : content)
  }

  const renderRichText = (text: string) => {
    if (!text) return null
    const parts = text.split(URL_RE)
    return parts.map((part, i) => {
      if (/^https?:\/\//i.test(part)) {
        return (
          <a
            key={i}
            href={part}
            target="_blank"
            rel="noreferrer"
            className="underline break-all"
            onClick={(e) => e.stopPropagation()}
          >
            {part}
          </a>
        )
      }
      return <span key={i}>{part}</span>
    })
  }

  /* ── Discovery derivations (all from real data) ── */
  const q = query.trim().toLowerCase()
  const searched = q
    ? channels.filter(
        (c: any) =>
          (c.name || '').toLowerCase().includes(q) ||
          (c.description || '').toLowerCase().includes(q)
      )
    : null
  const byFollowers = useMemo(
    () => [...channels].sort((a, b) => (b.follower_count ?? 0) - (a.follower_count ?? 0)),
    [channels]
  )
  const trending = useMemo(
    () =>
      [...channels].sort(
        (a, b) =>
          (b.follower_count ?? 0) + (b.post_count ?? 0) * 2 -
          ((a.follower_count ?? 0) + (a.post_count ?? 0) * 2)
      ),
    [channels]
  )
  const featured = byFollowers.slice(0, 3)
  const featuredIds = new Set(featured.map((c: any) => c.id))
  const trendingRows = trending.filter((c: any) => !featuredIds.has(c.id)).slice(0, 5)
  // Directory lists only what the sections above don't, so small
  // datasets never render the same card twice on one screen.
  const highlightedIds = new Set([
    ...featured.map((c: any) => c.id),
    ...trendingRows.map((c: any) => c.id),
  ])
  const restChannels = channels.filter((c: any) => !highlightedIds.has(c.id))
  const following = channels.filter((c: any) => c.followed || c.is_owner)

  const grouped = useMemo(() => {
    const groups: { key: string; label: string; items: any[] }[] = []
    // Posts + polls interleaved chronologically (polls are channel updates too).
    const feed = [
      ...posts.map((p: any) => ({ kind: 'post' as const, at: p.created_at, p })),
      ...polls.map((pl: any) => ({ kind: 'poll' as const, at: pl.created_at, pl })),
    ].sort(
      (a, b) =>
        new Date(a.at || 0).getTime() - new Date(b.at || 0).getTime()
    )
    for (const item of feed) {
      const label = fmtDatePill(item.at) || 'UPDATES'
      const last = groups[groups.length - 1]
      if (last && last.label === label) last.items.push(item)
      else groups.push({ key: `${label}-${groups.length}`, label, items: [item] })
    }
    return groups
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posts, polls])

  const hasMedia = (content: string) => postImages(content).length > 0 || postVideos(content).length > 0

  const mediaPosts = useMemo(() => posts.filter((p: any) => hasMedia(p.content || '')), [posts])

  // Reaction emojis for channel posts (broadcast has no replies — reactions only).
  const REACT_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏']

  const followBtn = (c: any, big = false) =>
    c.is_owner ? null : (
      <button
        onClick={(e) => {
          e.stopPropagation()
          follow(c.id, !c.followed)
        }}
        className={
          c.followed
            ? `${big ? 'px-5 py-2 text-sm' : 'px-3.5 py-1.5 text-[13px]'} rounded-full border border-subtle text-secondary font-semibold shrink-0 transition-all active:scale-95 min-h-[44px] inline-flex items-center`
            : `${big ? 'px-5 py-2 text-sm' : 'px-3.5 py-1.5 text-[13px]'} channel-follow-btn rounded-full font-semibold shrink-0 transition-all active:scale-95 min-h-[44px] inline-flex items-center`
        }
      >
        {c.followed ? 'Following' : 'Follow'}
      </button>
    )

  /* ═══════════ PROFILE VIEW ═══════════ */
  if (openChannel) {
    const openCover = coverStyleOf(openChannel)
    const openIcon = channelIcon(openChannel)
    const feedEmpty = profileTab === 'media' ? mediaPosts.length === 0 : posts.length === 0 && polls.length === 0
    return (
      <div className="h-full min-h-0 flex flex-col bg-card overflow-hidden">
        <div className="flex items-center gap-2 px-2 py-1.5 border-b border-[var(--k-border)] shrink-0">
          <button onClick={backToList} className="p-2 rounded-full hover:bg-muted transition-colors touch-44" aria-label="Back to channels">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="w-10 h-10 rounded-full flex items-center justify-center text-white text-base font-extrabold shrink-0 ring-2 ring-[var(--k-border)] overflow-hidden" style={avatarStyleOf(openChannel)}>
            {openChannel.avatar_url ? <img src={openChannel.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(openChannel.name)}
          </div>
          <div className="flex-1 min-w-0">
            <p className="font-bold text-[15px] flex items-center gap-1 truncate tracking-tight">
              <span className="truncate">{openChannel.name}</span>
              {openChannel.is_owner && <BadgeCheck className="w-4 h-4 text-sky-500 shrink-0" />}
            </p>
            <p className="text-xs text-muted-foreground truncate">
              {compactPlural(openChannel.follower_count ?? 0, 'follower')}
              {openChannel.is_owner ? ' · you own this channel' : ''}
            </p>
          </div>
          <button
            onClick={() => toggleMute(openChannel.id)}
            className="p-2 rounded-full hover:bg-muted transition-colors touch-44 text-secondary"
            aria-label={mutedMap[openChannel.id] ? 'Unmute channel' : 'Mute channel'}
            aria-pressed={!!mutedMap[openChannel.id]}
          >
            {mutedMap[openChannel.id] ? <BellOff className="w-5 h-5" /> : <Bell className="w-5 h-5" />}
          </button>
          <div className="relative">
            <button onClick={() => setMenuOpen((v) => !v)} className="p-2 rounded-full hover:bg-muted transition-colors touch-44" aria-label="Channel menu" aria-haspopup="menu" aria-expanded={menuOpen}>
              <MoreVertical className="w-5 h-5" />
            </button>
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                <div className="absolute right-0 top-full mt-1 w-48 rounded-xl border border-border bg-card kryzen-dropdown-glass shadow-2xl py-1 z-30 text-sm text-foreground overflow-hidden">
                  {!openChannel.is_owner && (
                    <button
                      onClick={() => follow(openChannel.id, !openChannel.followed)}
                      className="w-full text-left px-3 min-h-[44px] hover:bg-muted flex items-center gap-2"
                    >
                      {openChannel.followed ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                      {openChannel.followed ? 'Unfollow' : 'Follow'}
                    </button>
                  )}
                  <button onClick={copyInviteLink} className="w-full text-left px-3 min-h-[44px] hover:bg-muted flex items-center gap-2">
                    <Link2 className="w-4 h-4" /> Copy invite link
                  </button>
                  {openChannel.is_owner && (
                    <button onClick={() => { setEdit({ name: openChannel.name || '', desc: openChannel.description || '', icon: openChannel.icon || '', cover_theme: openChannel.cover_theme || '', avatar_url: openChannel.avatar_url || '', cover_url: openChannel.cover_url || '', category: openChannel.category || '', avatar_theme: openChannel.avatar_theme || '' }); setEditError(null); setMenuOpen(false) }} className="w-full text-left px-3 min-h-[44px] hover:bg-muted flex items-center gap-2">
                      <Pencil className="w-4 h-4" /> Edit channel
                    </button>
                  )}
                  {openChannel.is_owner && (
                    <button onClick={() => remove(openChannel.id)} className="w-full text-left px-3 min-h-[44px] hover:bg-muted text-destructive flex items-center gap-2">
                      <Trash2 className="w-4 h-4" /> Delete channel
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
          <button onClick={onClose} className="p-2 rounded-full hover:bg-muted transition-colors touch-44" aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 flex flex-col min-h-0 relative">
          <div ref={feedRef} onScroll={onFeedScroll} className="flex-1 overflow-y-auto min-h-0" style={{ background: 'radial-gradient(ellipse at 20% 0%, rgba(var(--accent-rgb), 0.10) 0%, transparent 55%), var(--bg-primary)' }}>
            {/* Identity */}
            <div className="m-3 rounded-[24px] overflow-hidden border border-subtle" style={{ background: 'linear-gradient(180deg, rgba(34,34,68,0.98), rgba(20,20,42,0.98))', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}>
              <div className="relative h-24 overflow-hidden" style={openCover}>
                <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.1), rgba(0,0,0,0.35))' }} />
                <span className="absolute -right-2 -bottom-7 text-[104px] leading-none font-extrabold text-white/10 select-none">
                  {openIcon || avatarLetter(openChannel.name)}
                </span>
              </div>
              <div className="px-4 pt-2.5 pb-3.5">
                <div className="flex items-center gap-3">
                  <div className="relative shrink-0">
                    <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-white text-xl font-extrabold shadow-lg ring-2 ring-white/10 overflow-hidden" style={avatarStyleOf(openChannel)}>
                      {openChannel.avatar_url ? <img src={openChannel.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(openChannel.name)}
                    </div>
                    {openIcon && (
                      <span className="absolute -bottom-1.5 -right-1.5 w-7 h-7 rounded-full flex items-center justify-center text-[16px]" style={{ background: '#14142a', border: '2px solid rgba(255,255,255,0.3)' }}>
                        {openIcon}
                      </span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-[17px] tracking-tight flex items-center gap-1.5 truncate">
                      <span className="truncate">{openChannel.name}</span>
                      {openChannel.is_owner && <BadgeCheck className="w-4 h-4 text-sky-500 shrink-0" />}
                    </p>
                    <p className="text-[11px] text-tertiary mt-0.5">
                      {compactPlural(openChannel.follower_count ?? 0, 'follower')} · {compactPlural(openChannel.post_count ?? 0, 'post')}
                      {openChannel.created_at ? ` · since ${fmtDate(openChannel.created_at)}` : ''}
                    </p>
                  </div>
                </div>
                {openChannel.description && (
                  <p className="text-[13px] text-secondary leading-relaxed mt-2">{openChannel.description}</p>
                )}
                <div className="flex items-center gap-2 mt-3">
                  {followBtn(openChannel, true)}
                  {!openChannel.is_owner && (
                    <button
                      onClick={() => toggleMute(openChannel.id)}
                      className={`p-2 rounded-full border border-subtle transition-all active:scale-95 touch-44 ${mutedMap[openChannel.id] ? 'text-tertiary' : 'text-primary'}`}
                      aria-label={mutedMap[openChannel.id] ? 'Unmute channel' : 'Mute channel'}
                      aria-pressed={!!mutedMap[openChannel.id]}
                    >
                      {mutedMap[openChannel.id] ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
                    </button>
                  )}
                  {openChannel.is_owner && (
                    <span className="text-[11px] font-bold uppercase tracking-wider text-primary border border-subtle px-2.5 py-1 rounded-full">Owner</span>
                  )}
                </div>
              </div>
            </div>

            {/* Profile tabs */}
            <div className="mx-3 mb-1 flex rounded-full bg-elevated border border-subtle p-1">
              {(['posts', 'media', 'about'] as const).map((t) => (
                <button
                  key={t}
                  aria-pressed={profileTab === t}
                  onClick={() => setProfileTab(t)}
                  className={`flex-1 py-1.5 min-h-[44px] rounded-full text-[13px] font-semibold capitalize transition-all ${
                    profileTab === t ? 'gradient-primary text-white shadow' : 'text-tertiary'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            {msg && <p role="status" className="px-4 pt-1 text-xs text-muted-foreground">{msg}</p>}

            {profileTab === 'about' ? (
              <div className="m-3 rounded-[20px] bg-elevated border border-subtle p-4 space-y-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-tertiary">About</p>
                  <p className="text-sm text-secondary mt-1 leading-relaxed">{openChannel.description || 'No description yet.'}</p>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  {[
                    [compact(openChannel.follower_count ?? 0), 'Followers'],
                    [String(openChannel.post_count ?? 0), 'Posts'],
                    [openChannel.created_at && asDate(openChannel.created_at)
                      ? asDate(openChannel.created_at)!.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
                      : '—', 'Created'],
                  ].map(([v, l]) => (
                    <div key={l} className="rounded-xl bg-card border border-subtle p-2.5">
                      <p className="text-sm font-bold truncate">{v}</p>
                      <p className="text-[11px] text-tertiary">{l}</p>
                    </div>
                  ))}
                </div>
                {openChannel.is_owner ? (
                  <button onClick={focusComposer} className="w-full py-2.5 rounded-xl btn-primary text-sm font-semibold">
                    Post an update
                  </button>
                ) : (
                  <button onClick={() => follow(openChannel.id, !openChannel.followed)} className={`w-full py-2.5 rounded-xl text-sm font-semibold min-h-[44px] ${openChannel.followed ? 'border border-subtle text-secondary' : 'btn-primary'}`}>
                    {openChannel.followed ? 'Following' : 'Follow channel'}
                  </button>
                )}
              </div>
            ) : postsLoading ? (
              <div className="px-3 py-2 space-y-3">
                {[0, 1].map((i) => (
                  <div key={i} className="rounded-[20px] bg-elevated border border-subtle p-4 space-y-2.5 animate-pulse">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-muted" />
                      <div className="h-3 w-28 rounded bg-muted" />
                    </div>
                    <div className="h-3 w-full rounded bg-muted" />
                    <div className="h-3 w-2/3 rounded bg-muted" />
                  </div>
                ))}
              </div>
            ) : feedEmpty ? (
              <div className="py-12 text-center px-8">
                <div className="w-16 h-16 rounded-full gradient-primary flex items-center justify-center text-white text-2xl font-extrabold mx-auto shadow-lg">
                  {avatarLetter(openChannel.name)}
                </div>
                <p className="text-[15px] font-semibold mt-3">{profileTab === 'media' ? 'No media yet' : 'No posts yet'}</p>
                <p className="text-[13px] text-muted-foreground mt-1">
                  {openChannel.is_owner ? 'Share the first update with your followers.' : 'New updates will appear here.'}
                </p>
                {openChannel.is_owner && profileTab === 'posts' && (
                  <button onClick={focusComposer} className="mt-4 px-5 py-2.5 rounded-full btn-primary text-sm font-semibold shadow-lg transition-all active:scale-95">
                    Post your first update
                  </button>
                )}
              </div>
            ) : (
              <div className="px-3 py-2 pb-6">
                {grouped
                  .map((g) => ({
                    ...g,
                    items: profileTab === 'media' ? g.items.filter((it: any) => it.kind === 'post' && hasMedia(it.p.content || '')) : g.items,
                  }))
                  .filter((g) => g.items.length > 0)
                  .map((g) => (
                    <div key={g.key}>
                      <div className="flex justify-center my-4">
                        <span className="px-4 py-1.5 rounded-full text-[11px] font-bold tracking-[0.08em] text-primary border border-subtle" style={{ background: 'rgba(28,28,56,0.9)', boxShadow: '0 2px 12px rgba(0,0,0,0.4)' }}>
                          {g.label}
                        </span>
                      </div>
                      <div className="space-y-4">
                        {g.items.map((item: any, i: number) => {
                          if (item.kind === 'poll') {
                            const pl = item.pl
                            return (
                              <div key={`poll-${pl.id}`}>
                                <div className="rounded-[20px] border overflow-hidden" style={{ background: 'linear-gradient(180deg, rgba(28,28,56,0.95), rgba(20,20,42,0.95))', borderColor: 'rgba(255,255,255,0.07)', boxShadow: '0 4px 20px rgba(0,0,0,0.4)' }}>
                                  <div className="flex items-center gap-2.5 px-3.5 pt-3">
                                    <div className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-extrabold shrink-0 shadow overflow-hidden" style={avatarStyleOf(openChannel)}>
                                      {openChannel.avatar_url ? <img src={openChannel.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(openChannel.name)}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <p className="text-[13px] font-bold truncate tracking-tight flex items-center gap-1">
                                        <span className="truncate">{openChannel.name}</span>
                                        {openChannel.is_owner && <BadgeCheck className="w-3.5 h-3.5 text-sky-500 shrink-0" />}
                                      </p>
                                      <p className="text-[11px] text-tertiary">📊 Poll · {fmtPostTime(pl.created_at)}</p>
                                    </div>
                                  </div>
                                  <div className="px-3.5 py-2.5">
                                    <PollCard
                                      poll={pl}
                                      userId={useAuthStore.getState().user?.id}
                                      onVote={(id, opts) => votePoll(id, opts)}
                                      onDelete={(id) => deletePoll(id)}
                                      onClosePoll={openChannel.is_owner ? (id) => closePoll(id) : undefined}
                                    />
                                  </div>
                                </div>
                              </div>
                            )
                          }
                          const p = item.p
                          const imgs = postImages(p.content || '')
                          const vids = postVideos(p.content || '')
                          const text = postText(p)
                          const isLatest = i === g.items.length - 1 && g.key === grouped[grouped.length - 1].key
                          return (
                            <div key={p.id}>
                              <article
                                className="channel-post-enter rounded-[20px] border overflow-hidden transition-transform hover:scale-[1.005]"
                                style={
                                  isLatest
                                    ? {
                                        animationDelay: `${Math.min(i * 70, 350)}ms`,
                                        background: 'linear-gradient(180deg, rgba(34,34,68,0.98), rgba(22,22,46,0.98))',
                                        borderColor: 'rgba(var(--accent-rgb), 0.45)',
                                        boxShadow: '0 8px 32px rgba(0,0,0,0.5), 0 0 24px rgba(var(--accent-rgb), 0.12)',
                                      }
                                    : {
                                        animationDelay: `${Math.min(i * 70, 350)}ms`,
                                        background: 'linear-gradient(180deg, rgba(28,28,56,0.95), rgba(20,20,42,0.95))',
                                        borderColor: 'rgba(255,255,255,0.07)',
                                        boxShadow: '0 4px 20px rgba(0,0,0,0.4)',
                                      }
                                }
                              >
                                {isLatest && <div className="h-1 kryzen-accent-gradient" />}
                                <div className="flex items-center gap-2.5 px-3.5 pt-3">
                                  <div className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-extrabold shrink-0 shadow overflow-hidden" style={avatarStyleOf(openChannel)}>
                                    {openChannel.avatar_url ? <img src={openChannel.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(openChannel.name)}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <p className="text-[13px] font-bold truncate tracking-tight flex items-center gap-1">
                                      <span className="truncate">{openChannel.name}</span>
                                      {openChannel.is_owner && <BadgeCheck className="w-3.5 h-3.5 text-sky-500 shrink-0" />}
                                    </p>
                                    <p className="text-[11px] text-tertiary">{fmtPostTime(p.created_at)}</p>
                                  </div>
                                  {isLatest && (
                                    <span className="text-[11px] font-bold uppercase tracking-wider text-white gradient-primary px-2.5 py-1 rounded-full shrink-0 shadow">New</span>
                                  )}
                                </div>
                                {imgs.length > 0 && (
                                  <div className="mt-2.5 bg-black">
                                    {imgs.map((u) => (
                                      <a key={u} href={u} target="_blank" rel="noreferrer" title="Open full image">
                                        <img src={u} alt="" loading="lazy" decoding="async" className="w-full max-h-[420px] object-contain bg-black" />
                                      </a>
                                    ))}
                                  </div>
                                )}
                                {vids.length > 0 && (
                                  <div className="mt-2.5 bg-black">
                                    {vids.map((u) => (
                                      <video key={u} src={u} controls playsInline preload="metadata" className="w-full max-h-80 bg-black" />
                                    ))}
                                  </div>
                                )}
                                {text ? (
                                  <div className="px-3.5 pt-2.5 pb-1">
                                    <p className="text-[15px] leading-[1.6] whitespace-pre-wrap break-words">{renderRichText(text)}</p>
                                  </div>
                                ) : (
                                  <div className="h-1.5" />
                                )}
                                <div className="px-3 pb-2.5 pt-1 flex items-center gap-1 flex-wrap">
                                  <button
                                    onClick={() => setReactFor((cur) => (cur === p.id ? null : p.id))}
                                    className={`h-8 px-2.5 rounded-full hover:bg-muted flex items-center justify-center gap-1 text-[13px] transition-all active:scale-90 touch-44 ${reactFor === p.id ? 'bg-muted text-primary' : 'text-tertiary hover:text-primary'}`}
                                    aria-label="React to post"
                                    aria-expanded={reactFor === p.id}
                                    title="React"
                                  >
                                    <span className="text-[15px] leading-none">❤️</span>
                                  </button>
                                  {(p.reactions || []).map((r: any) => (
                                    <button
                                      key={r.emoji}
                                      onClick={() => reactPost(p, r.emoji)}
                                      className={`h-8 px-2.5 rounded-full border flex items-center gap-1 text-[13px] transition-all active:scale-90 touch-44 ${r.mine ? 'border-primary/60 text-primary' : 'border-subtle text-secondary'}`}
                                      style={r.mine ? { background: 'rgba(var(--accent-rgb),0.12)' } : { background: 'rgba(255,255,255,0.04)' }}
                                      title={r.mine ? 'Remove reaction' : 'React'}
                                      aria-label={`${r.mine ? 'Remove' : 'Add'} ${r.emoji} reaction`}
                                      aria-pressed={!!r.mine}
                                    >
                                      <span className="leading-none">{r.emoji}</span>
                                      <span className="text-[12px] font-bold">{r.count}</span>
                                    </button>
                                  ))}
                                  <button
                                    onClick={() => forwardPost(p)}
                                    className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-tertiary hover:text-primary transition-all active:scale-90 touch-44"
                                    aria-label="Forward post"
                                    title="Forward / share"
                                  >
                                    <Forward className="w-4 h-4" />
                                  </button>
                                  {openChannel.is_owner && (
                                    <button
                                      onClick={() => deletePost(p)}
                                      className="w-8 h-8 rounded-full hover:bg-muted flex items-center justify-center text-tertiary hover:text-destructive transition-all active:scale-90 touch-44"
                                      aria-label="Delete post"
                                      title="Delete post"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                  <span className="flex-1" />
                                  <span className="text-[11px] text-tertiary">{fmtPostTime(p.created_at)}</span>
                                  {openChannel.is_owner && <Check className="w-3.5 h-3.5 text-tertiary" />}
                                </div>
                                {reactFor === p.id && (
                                  <div className="mx-3 mb-2.5 p-1.5 rounded-2xl border border-subtle flex items-center gap-0.5 overflow-x-auto no-scrollbar" style={{ background: 'rgba(12,12,24,0.97)' }}>
                                    {REACT_EMOJIS.map((e) => {
                                      const mine = (p.reactions || []).some((r: any) => r.emoji === e && r.mine)
                                      return (
                                        <button
                                          key={e}
                                          onClick={() => reactPost(p, e)}
                                          className={`text-[22px] p-1.5 rounded-xl transition-all active:scale-90 min-w-[44px] min-h-[44px] flex items-center justify-center ${mine ? 'ring-2 ring-primary' : 'hover:bg-muted'}`}
                                          style={mine ? { background: 'rgba(var(--accent-rgb),0.15)' } : undefined}
                                          aria-label={`React ${e}`}
                                          aria-pressed={mine}
                                        >
                                          {e}
                                        </button>
                                      )
                                    })}
                                  </div>
                                )}
                              </article>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>

          {showJump && (
            <button
              onClick={() => scrollFeedToBottom(true)}
              className="absolute bottom-24 right-4 w-10 h-10 rounded-full bg-elevated border border-subtle shadow-xl flex items-center justify-center text-secondary z-10 transition-all active:scale-90 touch-44"
              aria-label="Jump to latest"
            >
              <ChevronRight className="w-5 h-5 rotate-90" />
            </button>
          )}

          {openChannel.is_owner ? (
            <div className="shrink-0 px-2.5 pt-1.5 channel-composer bg-card border-t border-border">
              <div className="flex items-center gap-1.5">
                <div className="flex-1 flex items-center gap-1 rounded-full border px-1.5 py-1 transition-shadow focus-within:border-primary/60" style={{ ...fieldStyle, boxShadow: '0 4px 20px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)' }}>
                  <textarea
                    ref={composerRef}
                    value={draft}
                    rows={1}
                    onChange={(e) => { setDraft(e.target.value); autogrow(e.target) }}
                    onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') post(openChannel.id) }}
                    placeholder="Write an update…"
                    aria-label="Channel update"
                    title="Enter for new line"
                    className="flex-1 min-w-0 bg-transparent outline-none text-[15px] py-1.5 px-2 resize-none max-h-32 overflow-y-auto"
                    style={{ color: '#f0f0ff', caretColor: '#f0f0ff' }}
                  />
                  <button onClick={() => fileRef.current?.click()} disabled={uploading} className="p-2 rounded-full text-tertiary hover:text-secondary touch-44 disabled:opacity-40" aria-label="Attach photo or video">
                    <Paperclip className="w-5 h-5" />
                  </button>
                  <button onClick={() => setPollForm({ question: '', options: ['', ''] })} className="p-2 rounded-full text-tertiary hover:text-secondary touch-44" aria-label="Create poll" title="Create poll">
                    <BarChart3 className="w-5 h-5" />
                  </button>
                </div>
                {draft.trim() || uploading ? (
                  <button
                    onClick={() => post(openChannel.id)}
                    disabled={sending || uploading || !draft.trim()}
                    className="w-12 h-12 rounded-full btn-primary disabled:opacity-50 flex items-center justify-center shrink-0 transition-all active:scale-95"
                    aria-label="Post"
                    style={{ boxShadow: '0 4px 16px rgba(var(--accent-rgb), 0.45)' }}
                  >
                    <Send className="w-5 h-5" />
                  </button>
                ) : (
                  <button onClick={focusComposer} className="w-12 h-12 rounded-full bg-white text-black flex items-center justify-center shrink-0" aria-label="Write" title="Write an update">
                    <Mic className="w-5 h-5" />
                  </button>
                )}
              </div>
              <input ref={fileRef} type="file" accept="image/*,video/*" className="hidden" hidden aria-hidden="true" tabIndex={-1} style={{ display: 'none' }} onChange={(e) => handleFile(e.target.files?.[0])} />
              {uploading && <p className="text-[11px] text-tertiary px-2 pt-1">Uploading media…</p>}
            </div>
          ) : (
            <div className="shrink-0 p-3 border-t border-[var(--k-border)]">
              {!openChannel.followed ? (
                <button onClick={() => follow(openChannel.id, true)} className="w-full py-2.5 rounded-full btn-primary text-sm font-semibold transition-all active:scale-[0.99] min-h-[44px]">
                  Follow channel
                </button>
              ) : (
                <p className="text-xs text-tertiary text-center">You follow this channel — only the owner can post.</p>
              )}
            </div>
          )}
        </div>

        {/* Owner edit dialog (PATCH) — name, desc, icon, theme, avatar, cover */}
        {edit && openChannel?.is_owner && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={() => !savingEdit && setEdit(null)}>
            <div ref={editDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="edit-channel-title" className="bg-card border border-border rounded-t-3xl sm:rounded-3xl w-full sm:max-w-md p-5 animate-slide-up max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-4">
                <h2 id="edit-channel-title" className="font-bold text-[17px] tracking-tight">Edit channel</h2>
                <button onClick={() => !savingEdit && setEdit(null)} className="p-2 rounded-full hover:bg-muted touch-44" aria-label="Cancel editing">
                  <X className="w-5 h-5" />
                </button>
              </div>
              {/* Live preview */}
              <div className="rounded-2xl overflow-hidden border border-subtle mb-3">
                <div className="h-16" style={(() => {
                  if (edit.cover_url) return { backgroundImage: `url(${edit.cover_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                  const t = CHANNEL_THEMES.find((x) => x.id === edit.cover_theme)
                  if (t) return { backgroundImage: `url(${t.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                  const g = artOf(edit.cover_theme)
                  if (g) return { background: `linear-gradient(120deg, ${g[0]}, ${g[1]})` }
                  return { backgroundImage: `url(${CHANNEL_THEMES[0].url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                })()} />
                <div className="p-3 flex items-center gap-3" style={{ background: 'rgba(20,20,42,0.9)' }}>
                  <span className="relative shrink-0">
                    <span className="w-11 h-11 rounded-xl flex items-center justify-center text-white font-extrabold overflow-hidden flex" style={(() => { const t = AVATAR_THEMES.find((x) => x.id === edit.avatar_theme); return t ? { background: `linear-gradient(135deg, ${t.c1}, ${t.c2})` } : { background: 'linear-gradient(135deg,#7c5cfc,#22d3ee)' } })()}>
                      {edit.avatar_url ? <img src={edit.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(edit.name || '?')}
                    </span>
                    {edit.icon && (
                      <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full flex items-center justify-center text-[14px] pointer-events-none" style={{ background: '#14142a', border: '2px solid rgba(255,255,255,0.3)' }}>
                        {edit.icon}
                      </span>
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="font-bold truncate text-sm">{edit.name || 'Channel name'}</p>
                    <p className="text-xs text-muted-foreground truncate">{edit.desc || 'No description'}</p>
                  </div>
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <label htmlFor="channel-edit-name" className="text-xs font-semibold text-muted-foreground">Name</label>
                  <input
                    id="channel-edit-name"
                    autoFocus
                    value={edit.name}
                    onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') void saveEdit() }}
                    placeholder="Channel name"
                    aria-label="Channel name"
                    maxLength={100}
                    className="mt-1 w-full px-4 py-2.5 rounded-xl border outline-none text-base min-h-[44px]"
                    style={fieldStyle}
                  />
                </div>
                <div>
                  <label htmlFor="channel-edit-desc" className="text-xs font-semibold text-muted-foreground">Description</label>
                  <input
                    id="channel-edit-desc"
                    value={edit.desc}
                    onChange={(e) => setEdit({ ...edit, desc: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') void saveEdit() }}
                    placeholder="What is this channel about? (optional)"
                    aria-label="Channel description"
                    maxLength={500}
                    className="mt-1 w-full px-4 py-2.5 rounded-xl border outline-none text-base min-h-[44px]"
                    style={fieldStyle}
                  />
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Logo emoji — logo-keela side kaatum</p>
                  <div className="grid grid-cols-8 gap-1.5 max-h-32 overflow-y-auto pr-0.5">
                    {CHANNEL_ICONS.map((em) => (
                      <button key={em} onClick={() => setEdit((e) => { if (!e) return e; const icon = e.icon === em ? '' : em; const auto = ICON_CATEGORY[icon]; return { ...e, icon, category: e.category || auto || '' } })} className={`text-2xl p-2 rounded-xl transition-all active:scale-90 min-h-[48px] flex items-center justify-center ${edit.icon === em ? 'ring-2 ring-primary' : 'hover:bg-muted'}`} style={edit.icon === em ? { background: 'rgba(var(--accent-rgb),0.15)' } : undefined} aria-label={`Logo emoji ${em}`}>
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Category</p>
                  <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                    {[{ id: '', label: 'General' }, ...CATEGORIES.map((k) => ({ id: k.id, label: `${k.emoji} ${k.label}` }))].map((o) => (
                      <button key={o.id || 'none'} onClick={() => setEdit({ ...edit, category: o.id })} aria-pressed={edit.category === o.id} className={`shrink-0 px-3 py-2 rounded-full text-xs font-bold transition-all active:scale-95 min-h-[44px] ${edit.category === o.id ? 'text-white' : 'bg-muted text-muted-foreground'}`} style={edit.category === o.id ? { background: 'linear-gradient(90deg,#4f46e5,#d946ef)' } : undefined}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Logo style — inbuilt</p>
                  <div className="grid grid-cols-8 gap-1.5">
                    {AVATAR_THEMES.map((t) => (
                      <button key={t.id} onClick={() => setEdit({ ...edit, avatar_theme: edit.avatar_theme === t.id ? '' : t.id })} className={`w-full aspect-square rounded-full transition-all active:scale-90 ${edit.avatar_theme === t.id ? 'ring-2 ring-primary ring-offset-2 ring-offset-transparent' : 'hover:opacity-90'}`} style={{ background: `linear-gradient(135deg, ${t.c1}, ${t.c2})` }} title={t.id} aria-label={`Logo style ${t.id}`} />
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Logo templates — one tap sample</p>
                  <div className="grid grid-cols-3 gap-2">
                    {LOGO_TEMPLATES.map((t) => (
                      <button key={t.name} onClick={() => setEdit({ ...edit, icon: t.icon, cover_theme: t.cover, cover_url: '', avatar_theme: t.avatar, category: edit.category || ICON_CATEGORY[t.icon] || '' })} className="rounded-xl overflow-hidden border border-subtle hover:border-primary/50 transition-all active:scale-95 text-left">
                        <span className="h-10 block" style={{ backgroundImage: `url(${CHANNEL_THEMES.find((x) => x.id === t.cover)?.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
                        <span className="p-1.5 flex items-center gap-1.5" style={{ background: 'rgba(20,20,42,0.9)' }}>
                          <span className="text-lg leading-none">{t.icon}</span>
                          <span className="text-[11px] font-bold truncate">{t.name}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Cover theme — image (inbuilt)</p>
                  <div className="grid grid-cols-4 gap-2">
                    {CHANNEL_THEMES.map((t) => (
                      <button key={t.id} onClick={() => setEdit({ ...edit, cover_theme: edit.cover_theme === t.id ? '' : t.id, cover_url: '' })} className={`h-12 rounded-xl overflow-hidden transition-all active:scale-95 ${edit.cover_theme === t.id && !edit.cover_url ? 'ring-2 ring-primary' : 'hover:opacity-90'}`} title={t.name} aria-label={`Theme ${t.name}`}>
                        <img src={t.url} alt={t.name} loading="lazy" className="w-full h-full object-cover" />
                      </button>
                    ))}
                  </div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5 mt-3">Inbuilt art — offline (no photo)</p>
                  <div className="grid grid-cols-4 gap-2">
                    {COVERS.map((g, i) => (
                      <button key={`art-${i}`} onClick={() => setEdit({ ...edit, cover_theme: edit.cover_theme === `art-${i}` ? '' : `art-${i}`, cover_url: '' })} className={`min-h-[44px] rounded-xl transition-all active:scale-95 ${edit.cover_theme === `art-${i}` ? 'ring-2 ring-primary' : 'hover:opacity-90'}`} aria-pressed={edit.cover_theme === `art-${i}`} style={{ background: `linear-gradient(120deg, ${g[0]}, ${g[1]})` }} title={`Art ${i + 1}`} aria-label={`Inbuilt art ${i + 1}`} />
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-xl border border-subtle p-2.5">
                    <p className="text-xs font-semibold text-muted-foreground mb-1.5">Avatar photo</p>
                    {edit.avatar_url && <img src={edit.avatar_url} alt="" className="w-full h-16 object-cover rounded-lg mb-1.5" />}
                    <div className="flex gap-1.5">
                      <button onClick={() => document.getElementById('edit-avatar-input')?.click()} disabled={savingEdit || uploadingAvatar} className="flex-1 px-2 py-2 rounded-lg bg-muted text-xs font-semibold disabled:opacity-50 min-h-[44px]">
                        {uploadingAvatar ? '…' : edit.avatar_url ? 'Change' : 'Upload'}
                      </button>
                      {edit.avatar_url && (
                        <button onClick={() => setEdit({ ...edit, avatar_url: '' })} disabled={savingEdit} className="px-2 py-2 rounded-lg text-xs text-destructive hover:bg-muted min-h-[44px]">X</button>
                      )}
                    </div>
                    <input id="edit-avatar-input" type="file" accept="image/*" className="hidden" hidden style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadChannelImage(f, 'avatar'); e.target.value = '' }} />
                  </div>
                  <div className="rounded-xl border border-subtle p-2.5">
                    <p className="text-xs font-semibold text-muted-foreground mb-1.5">Cover photo</p>
                    {edit.cover_url && <img src={edit.cover_url} alt="" className="w-full h-16 object-cover rounded-lg mb-1.5" />}
                    <div className="flex gap-1.5">
                      <button onClick={() => document.getElementById('edit-cover-input')?.click()} disabled={savingEdit || uploadingAvatar} className="flex-1 px-2 py-2 rounded-lg bg-muted text-xs font-semibold disabled:opacity-50 min-h-[44px]">
                        {uploadingAvatar ? '…' : edit.cover_url ? 'Change' : 'Upload'}
                      </button>
                      {edit.cover_url && (
                        <button onClick={() => setEdit({ ...edit, cover_url: '' })} disabled={savingEdit} className="px-2 py-2 rounded-lg text-xs text-destructive hover:bg-muted min-h-[44px]">X</button>
                      )}
                    </div>
                    <input id="edit-cover-input" type="file" accept="image/*" className="hidden" hidden style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadChannelImage(f, 'cover'); e.target.value = '' }} />
                  </div>
                </div>
              </div>
              {editError && <p className="text-xs text-destructive mt-2">{editError}</p>}
              <div className="flex gap-2 mt-4">
                <button onClick={() => setEdit(null)} disabled={savingEdit} className="px-4 py-2.5 rounded-xl bg-muted text-sm font-medium disabled:opacity-50 min-h-[44px]">
                  Cancel
                </button>
                <button onClick={saveEdit} disabled={savingEdit || !edit.name.trim()} className="flex-1 py-2.5 rounded-xl btn-primary text-sm font-semibold disabled:opacity-50 min-h-[44px]">
                  {savingEdit ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Owner poll creator */}
        {pollForm && openChannel?.is_owner && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={() => !creatingPoll && setPollForm(null)}>
            <div ref={pollDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="create-poll-title" className="bg-card border border-border rounded-t-3xl sm:rounded-3xl w-full sm:max-w-md p-5 animate-slide-up max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between mb-3">
                <h2 id="create-poll-title" className="font-bold text-[17px] tracking-tight flex items-center gap-2">
                  <BarChart3 className="w-5 h-5 text-primary" /> New poll
                </h2>
                <button onClick={() => !creatingPoll && setPollForm(null)} className="p-2 rounded-full hover:bg-muted touch-44" aria-label="Cancel poll">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <input
                autoFocus
                value={pollForm.question}
                onChange={(e) => setPollForm({ ...pollForm, question: e.target.value })}
                placeholder="Ask something…"
                aria-label="Poll question"
                maxLength={200}
                className="w-full px-4 py-2.5 rounded-xl border outline-none text-base min-h-[44px]"
                style={fieldStyle}
              />
              <div className="space-y-2 mt-3">
                {pollForm.options.map((opt, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <input
                      value={opt}
                      onChange={(e) => { const n = [...pollForm.options]; n[i] = e.target.value; setPollForm({ ...pollForm, options: n }) }}
                      placeholder={`Option ${i + 1}`}
                      aria-label={`Poll option ${i + 1}`}
                      maxLength={100}
                      className="flex-1 min-w-0 px-4 py-2.5 rounded-xl border outline-none text-sm min-h-[44px]"
                      style={fieldStyle}
                    />
                    {pollForm.options.length > 2 && (
                      <button onClick={() => setPollForm({ ...pollForm, options: pollForm.options.filter((_, j) => j !== i) })} className="p-2 rounded-full hover:bg-muted text-tertiary hover:text-destructive touch-44" aria-label={`Remove option ${i + 1}`}>
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {pollForm.options.length < 8 && (
                <button onClick={() => setPollForm({ ...pollForm, options: [...pollForm.options, ''] })} className="mt-2 text-xs font-semibold text-primary hover:underline min-h-[44px]">
                  + Add option
                </button>
              )}
              <p className="text-[11px] text-tertiary mt-2">Single choice · followers tap to vote · you can close it anytime.</p>
              <div className="flex gap-2 mt-3">
                <button onClick={() => setPollForm(null)} disabled={creatingPoll} className="px-4 py-2.5 rounded-xl bg-muted text-sm font-medium disabled:opacity-50 min-h-[44px]">
                  Cancel
                </button>
                <button onClick={createPoll} disabled={creatingPoll || !pollForm.question.trim() || pollForm.options.filter((o) => o.trim()).length < 2} className="flex-1 py-2.5 rounded-xl btn-primary text-sm font-semibold disabled:opacity-50 min-h-[44px]">
                  {creatingPoll ? 'Posting…' : 'Post poll'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  /* ═══════════ DISCOVER VIEW ═══════════ */
  return (
    <div className="channels-panel h-full min-h-0 flex flex-col overflow-hidden">
      {/* Header — new mock: hamburger, avatar, title, bell, menu, close */}
      <div className="px-3 min-[380px]:px-4 pt-3 min-[380px]:pt-4 pb-1 flex items-center gap-2 min-[380px]:gap-3 shrink-0">
        <div className="kryzen-avatar-material w-10 h-10 min-[380px]:w-12 min-[380px]:h-12 rounded-full shrink-0 flex items-center justify-center text-white text-lg min-[380px]:text-xl font-extrabold overflow-hidden">
          {channels[0]?.avatar_url ? <img src={channels[0].avatar_url} alt="" className="w-full h-full object-cover rounded-full" /> : channels[0]?.icon ? <span className="text-xl min-[380px]:text-2xl">{channels[0].icon}</span> : 'K'}
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="font-extrabold text-[19px] min-[380px]:text-[22px] tracking-tight flex items-center gap-1.5 text-white truncate">
            <span className="truncate">Channels</span>
            {channels.length > 0 && (
              <span className="channel-count-badge text-[11px] font-bold px-1.5 py-0.5 rounded-md shrink-0">{channels.length}</span>
            )}
          </h1>
          <p className="channel-subtitle text-[12px] min-[380px]:text-[13px] mt-0 leading-snug">Discover and follow channels</p>
        </div>
        <button onClick={() => setMsg('You are all caught up')} className="relative p-1 text-slate-200 touch-44 shrink-0" aria-label="Channel updates">
          <Bell className="w-5 h-5 min-[380px]:w-6 min-[380px]:h-6" />
        </button>
        <div className="relative shrink-0">
          <button onClick={() => setMenuOpen((v) => !v)} className="p-1 text-slate-200 touch-44" aria-label="Channels menu" aria-haspopup="menu" aria-expanded={menuOpen}>
            <MoreVertical className="w-5 h-5 min-[380px]:w-6 min-[380px]:h-6" />
          </button>
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
              <div className="absolute right-0 top-full mt-1 w-52 rounded-xl border border-border bg-card kryzen-dropdown-glass shadow-2xl py-1 z-30 text-sm text-foreground overflow-hidden">
                <button onClick={() => { setWizard({ step: 1, name: '', desc: '', icon: '', cover_theme: '', avatar_url: '', cover_url: '', category: '', avatar_theme: '' }); setMenuOpen(false) }} className="w-full text-left px-3 min-h-[44px] hover:bg-muted flex items-center gap-2">
                  <Plus className="w-4 h-4" /> New channel
                </button>
                <button onClick={() => { setTab('all'); setMenuOpen(false) }} className="w-full text-left px-3 min-h-[44px] hover:bg-muted flex items-center gap-2">
                  <LayoutGrid className="w-4 h-4" /> All channels
                </button>
                {openChannel && (
                  <button onClick={copyInviteLink} className="w-full text-left px-3 min-h-[44px] hover:bg-muted flex items-center gap-2">
                    <Link2 className="w-4 h-4" /> Copy invite link
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        <button onClick={onClose} className="w-9 h-9 min-[380px]:w-10 min-[380px]:h-10 rounded-full flex items-center justify-center text-slate-200 transition-all active:scale-95 touch-44 shrink-0" style={{ background: 'rgba(255,255,255,0.06)' }} aria-label="Close">
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="px-4 pt-2.5 shrink-0">
        <div className="channel-search flex items-center gap-2 pl-4 pr-2 py-2 rounded-full transition-colors">
          <Search className="channel-meta-icon w-5 h-5 shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search channels..."
            className="flex-1 min-w-0 bg-transparent outline-none text-base"
            style={{ color: '#f0f0ff' }}
            aria-label="Search channels"
          />
          {query ? (
            <button onClick={() => setQuery('')} className="p-2 rounded-full hover:bg-white/10 touch-44" aria-label="Clear search">
              <X className="w-4 h-4 text-slate-400" />
            </button>
          ) : (
            <button onClick={() => { setSortAz((v) => !v); setMsg(sortAz ? 'Sorted by newest' : 'Sorted A–Z') }} className={`p-2 rounded-full hover:bg-white/10 touch-44 ${sortAz ? 'ring-2 ring-primary' : ''}`} aria-label="Toggle A to Z sort" aria-pressed={sortAz} title={sortAz ? 'Sorted A–Z (tap for newest)' : 'Sort A–Z'}>
              <SlidersHorizontal className="w-5 h-5 text-slate-300" />
            </button>
          )}
        </div>
        {!q && (
          <div className="channel-tabbar" role="tablist" aria-label="Channel views">
            {([
              { id: 'discover', label: 'Discover', ariaLabel: 'Discover channels', icon: Compass, count: channels.length },
              { id: 'following', label: 'Following', ariaLabel: 'Following channels', icon: Users, count: following.length },
              { id: 'all', label: 'All', ariaLabel: 'All Channels', icon: LayoutGrid, count: 0 },
            ] as const).map((t) => {
              const Icon = t.icon
              const active = tab === t.id
              return (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={active}
                  aria-label={t.ariaLabel}
                  onClick={() => setTab(t.id)}
                  className={`channel-tab ${active ? 'channel-tab-active' : ''}`}

                >
                  <Icon className="channel-tab-icon w-4 h-4 shrink-0" aria-hidden="true" /> <span className="channel-tab-label">{t.label}</span>
                  {t.count > 0 && (
                    <span className="channel-count-badge text-[11px] font-bold px-1.5 py-0.5 rounded-md shrink-0">{t.count}</span>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {msg && <p role="status" className="px-4 pt-1.5 text-xs text-muted-foreground shrink-0">{msg}</p>}

      <div className="channels-scroll flex-1 overflow-y-auto min-h-0">
        {loading ? (
          <div className="px-3 py-3 space-y-3">
            <div className="rounded-[22px] overflow-hidden border border-subtle animate-pulse">
              <div className="h-28 bg-muted" />
              <div className="p-3.5 space-y-2">
                <div className="h-4 w-2/3 rounded bg-muted" />
                <div className="h-3 w-1/3 rounded bg-muted" />
              </div>
            </div>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-1 py-2 animate-pulse">
                <div className="w-12 h-12 rounded-full bg-muted shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-1/2 rounded bg-muted" />
                  <div className="h-3 w-1/3 rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="py-12 text-center px-8">
            <div className="w-16 h-16 rounded-[22px] bg-elevated border border-subtle flex items-center justify-center mx-auto">
              <Search className="w-7 h-7 text-tertiary" />
            </div>
            <p className="text-[16px] font-bold mt-4 tracking-tight">Couldn&apos;t load channels</p>
            <p className="text-[13px] text-muted-foreground mt-1 max-w-[240px] mx-auto">
              Check your connection and try again — nothing was lost.
            </p>
            <button onClick={load} className="mt-4 px-5 py-2.5 rounded-full btn-primary text-sm font-semibold shadow-lg transition-all active:scale-95">
              Retry
            </button>
          </div>
        ) : channels.length === 0 ? (
          <div className="py-12 text-center px-8">
            <div className="w-16 h-16 rounded-[22px] gradient-primary flex items-center justify-center mx-auto shadow-lg">
              <Sparkles className="w-7 h-7 text-white" />
            </div>
            <p className="text-[16px] font-bold mt-4 tracking-tight">Discover something new</p>
            <p className="text-[13px] text-muted-foreground mt-1 max-w-[240px] mx-auto">
              Follow channels that match your interests and build your feed.
            </p>
            <button onClick={() => setWizard({ step: 1, name: '', desc: '', icon: '', cover_theme: '', avatar_url: '', cover_url: '', category: '', avatar_theme: '' })} className="mt-4 px-5 py-2.5 rounded-full btn-primary text-sm font-semibold shadow-lg transition-all active:scale-95">
              Create a channel
            </button>
          </div>
        ) : searched ? (
          <div className="px-3 pt-2">
            {searched.length === 0 ? (
              <div className="py-10 text-center px-8">
                <p className="text-[15px] font-semibold">Nothing matches “{query}”</p>
                <p className="text-[13px] text-muted-foreground mt-1">Try a different search — or start the channel yourself.</p>
                <button onClick={() => { setWizard({ step: 1, name: query, desc: '', icon: '', cover_theme: '', avatar_url: '', cover_url: '', category: '', avatar_theme: '' }); setQuery('') }} className="mt-4 px-5 py-2.5 rounded-full btn-primary text-sm font-semibold transition-all active:scale-95">
                  Create “{query.trim().slice(0, 24)}”
                </button>
              </div>
            ) : (
              searched.filter((c: any) => matchesCat(c, activeCat)).map((c: any) => <ChannelRow key={c.id} c={c} />)
            )}
          </div>
        ) : tab === 'following' ? (
          <div className="px-3 pt-2">
            {following.length === 0 ? (
              <div className="py-10 text-center px-8">
                <div className="w-16 h-16 rounded-full bg-elevated border border-subtle flex items-center justify-center mx-auto">
                  <Bell className="w-7 h-7 text-tertiary" />
                </div>
                <p className="text-[15px] font-semibold mt-3">You follow nothing yet</p>
                <p className="text-[13px] text-muted-foreground mt-1">Channels you follow will live here.</p>
                <button onClick={() => setTab('discover')} className="mt-4 px-5 py-2.5 rounded-full btn-primary text-sm font-semibold transition-all active:scale-95">
                  Explore channels
                </button>
              </div>
            ) : (
              sortList(following.filter((c: any) => matchesCat(c, activeCat))).map((c: any) => <ChannelRow key={c.id} c={c} />)
            )}
          </div>
        ) : tab === 'all' ? (
          <div className="px-4 pt-3 pb-6">
            <div className="flex items-center gap-2 pb-2.5">
              <LayoutGrid className="w-4 h-4 text-purple-300" />
              <h2 className="text-[15px] font-extrabold text-white">All Channels</h2>
              <span className="text-[11px] font-bold px-1.5 py-0.5 rounded-md text-white" style={{ background: 'rgba(168,85,247,0.35)' }}>{channels.length}</span>
            </div>
            <div className="rounded-[20px] overflow-hidden" style={{ background: '#0d0d24', border: '1px solid rgba(255,255,255,0.06)' }}>
              {sortList(channels.filter((c: any) => matchesCat(c, activeCat))).map((c: any) => <ChannelRow key={c.id} c={c} />)}
            </div>
          </div>
        ) : (
          <div className="pt-2 space-y-4 pb-6">
            {/* HERO — Discover Amazing Communities & Creators */}
            <section className="px-3 min-[380px]:px-4">
              <div className="channel-hero relative rounded-[20px] min-[380px]:rounded-[24px] overflow-hidden">
                <img src={HERO_IMG} alt="" className="channel-hero-img absolute inset-0 w-full h-full object-cover" />
                <div className="channel-hero-shade absolute inset-0" />
                <div className="relative p-3.5 min-[380px]:p-4 min-h-[150px] flex flex-col justify-center">
                  <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-amber-200 flex items-center gap-1.5">Featured</p>
                  <h2 className="text-[18px] min-[380px]:text-[21px] leading-[1.2] font-extrabold text-white mt-1">Discover Amazing<br /><span className="text-primary">Communities & Creators</span></h2>
                  <p className="channel-hero-copy text-[13px] mt-1 max-w-[230px]">Join channels, meet new people, and be part of something great.</p>
                  <div className="flex items-center justify-between mt-2.5 gap-2">
                    <button onClick={() => document.getElementById('trending-channels')?.scrollIntoView({ behavior: 'smooth' })} className="channel-explore-btn shrink-0 min-h-[44px] px-4 min-[380px]:px-5 py-2 min-[380px]:py-2.5 rounded-full text-[13px] min-[380px]:text-[14px] font-bold flex items-center gap-1.5 whitespace-nowrap transition-all active:scale-95">
                      Explore Now <ArrowRight className="w-3.5 h-3.5 min-[380px]:w-4 min-[380px]:h-4 shrink-0" />
                    </button>
                    {channels.length > 0 && (
                      <div className="hidden min-[340px]:block shrink-0 text-right">
                        <p className="text-[12px] min-[380px]:text-[13px] font-extrabold text-white leading-none whitespace-nowrap">{channels.length}</p>
                        <p className="channel-meta text-[12px] mt-0.5 whitespace-nowrap">{channels.length === 1 ? 'channel' : 'channels'} to explore</p>
                      </div>
                    )}
                  </div>
                </div>
                <div className="absolute bottom-2.5 right-3.5 flex gap-1.5">
                  <span className="w-5 h-1.5 rounded-full bg-white/80" />
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'rgba(255,255,255,0.35)' }} />
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'rgba(255,255,255,0.35)' }} />
                </div>
              </div>
            </section>
            {featured.length > 0 && (
              <section id="trending-channels">
                <div className="flex items-center justify-between px-3 min-[380px]:px-4 pb-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Rocket className="w-4 h-4 min-[380px]:w-5 min-[380px]:h-5 text-pink-300 shrink-0" />
                    <h2 className="text-[15px] min-[380px]:text-[17px] font-extrabold text-white truncate">Trending Channels</h2>
                  </div>
                  <button onClick={() => setTab('all')} className="min-h-[44px] px-2 -mr-2 text-[13px] min-[380px]:text-[14px] font-semibold text-purple-300 flex items-center gap-1 shrink-0">
                    View all <span>→</span>
                  </button>
                </div>
                <div
                  ref={cardRowRef}
                  role="region"
                  aria-label="Trending channels, scroll horizontally for more"
                  tabIndex={0}
                  data-testid="channel-card-row"
                  onPointerDown={onCardRowPointerDown}
                  onPointerMove={onCardRowPointerMove}
                  onPointerUp={endCardDrag}
                  onPointerCancel={endCardDrag}
                  onClickCapture={onCardRowClickCapture}
                  onKeyDown={onCardRowKeyDown}
                  className="channel-card-row flex gap-3 overflow-x-auto px-3 min-[380px]:px-4 pt-1 pb-3"
                >
                  {[...featured, ...trendingRows.slice(0, 2)].filter((c: any) => matchesCat(c, activeCat)).map((c: any, idx: number) => {
                    const isFeatured = idx < featured.length
                    const cIcon = channelIcon(c)
                    const canOpen = c.followed || c.is_owner
                    const created = c.created_at && asDate(c.created_at)
                      ? asDate(c.created_at)!.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
                      : '—'
                    return (
                      <article
                        key={c.id}
                        onClick={() => tapCard(c)}
                        className="channel-card snap-start shrink-0 rounded-[18px] overflow-hidden transition-all active:scale-[0.98] cursor-pointer"

                      >
                        <div className="channel-card-cover relative h-24 overflow-hidden" style={coverStyleOf(c)}>
                          <div className="channel-card-shade absolute inset-0" />
                          {isFeatured && (
                            <span className="channel-crown-badge absolute top-2.5 left-2.5 w-8 h-8 rounded-full flex items-center justify-center" aria-label="Featured channel">
                              <Crown className="w-3.5 h-3.5 text-amber-300" fill="currentColor" />
                            </span>
                          )}
                          <button
                            onClick={(e) => { e.stopPropagation(); setCardMenu(c) }}
                            className="channel-card-options absolute top-1 right-1 w-11 h-11 rounded-full flex items-center justify-center text-white"
                            aria-label={`Options for ${c.name}`}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="px-3 pb-3">
                          <div className="relative z-10 flex items-center gap-2 -mt-5 mb-1 min-w-0">
                            <div className="relative shrink-0">
                              <div className="w-12 h-12 rounded-full flex items-center justify-center text-white text-lg font-extrabold overflow-hidden ring-2 ring-[var(--bg-card)]" style={avatarStyleOf(c)}>
                                {c.avatar_url ? <img src={c.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(c.name)}
                              </div>
                              {cIcon && (
                                <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full flex items-center justify-center text-[14px]" style={{ background: '#0d0d24', border: '1.5px solid rgba(255,255,255,0.3)' }}>
                                  {cIcon}
                                </span>
                              )}
                            </div>
                            {(() => {
                              const catId = categoryOf(c)
                              const cat = CATEGORIES.find((k) => k.id === catId)
                              return cat ? (
                                <span className="channel-category-pill ml-1 px-2 py-1 rounded-full text-xs font-semibold flex items-center gap-1 min-w-0">
                                  {cat.emoji} {cat.label}
                                </span>
                              ) : null
                            })()}
                          </div>
                          <button type="button" onClick={(e) => { e.stopPropagation(); tapCard(c) }} aria-label={canOpen ? `Open ${c.name}` : `Follow ${c.name}`} className="block w-full min-h-[44px] text-left text-[14px] min-[380px]:text-[15px] font-extrabold truncate tracking-tight text-white">
                            {c.name}
                          </button>
                          <p className="channel-meta text-[13px] truncate">{(c.description || '').split('\n')[0] || 'Build. Share. Grow.'}</p>
                          <div className="channel-meta-grid mt-2 text-xs font-bold text-white">
                            <span className="flex items-center gap-0.5 whitespace-nowrap"><Users className="channel-meta-icon w-3.5 h-3.5 shrink-0" /> {compact(c.follower_count ?? 0)}</span>
                            <span className="flex items-center gap-0.5 whitespace-nowrap"><MessageSquare className="channel-meta-icon w-3.5 h-3.5 shrink-0" /> {c.post_count ?? 0}</span>
                            <span className="flex items-center gap-0.5 whitespace-nowrap"><Calendar className="channel-meta-icon w-3.5 h-3.5 shrink-0" /> {created}</span>
                            <span className="channel-meta font-normal">Followers</span>
                            <span className="channel-meta font-normal">Posts</span>
                            <span className="channel-meta font-normal">Created</span>
                          </div>
                          {!c.is_owner && !c.followed ? (
                            <button onClick={(e) => { e.stopPropagation(); follow(c.id, true) }} className="channel-follow-btn w-full min-h-[44px] mt-2.5 py-2 rounded-full text-[13px] font-bold flex items-center justify-center gap-2 transition-all active:scale-[0.98]">
                              <Users className="w-3.5 h-3.5" /> Follow
                            </button>
                          ) : c.is_owner ? (
                            <div className="mt-2.5 flex min-h-[44px] items-center justify-center">
                              <span className="channel-owner-badge inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold">
                                <Check className="w-3.5 h-3.5" aria-hidden="true" /> Owner
                              </span>
                            </div>
                          ) : (
                            <button onClick={(e) => { e.stopPropagation(); follow(c.id, false) }} aria-pressed="true" className="channel-following-btn w-full min-h-[44px] mt-2.5 py-2 rounded-full text-[13px] font-bold flex items-center justify-center gap-2 transition-all active:scale-[0.98]">
                              <Check className="w-3.5 h-3.5" /> Following
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })}
                  {activeCat && [...featured, ...trendingRows.slice(0, 2)].filter((c: any) => matchesCat(c, activeCat)).length === 0 && (
                    <p className="px-4 py-3 text-[13px]" style={{ color: '#9ca3af' }}>
                      Indha category-la innum channel illa — <button onClick={() => setActiveCat(null)} className="min-h-[44px] px-2 font-bold text-purple-300">Clear</button> pannunga.
                    </p>
                  )}
                </div>
              </section>
            )}
            {/* Categories — Popular Right Now (real filter) */}
            <section>
              <div className="flex items-center gap-1.5 px-3 min-[380px]:px-4 pb-2">
                <Flame className="w-4 h-4 min-[380px]:w-5 min-[380px]:h-5 text-pink-400 shrink-0" fill="currentColor" />
                <h2 className="text-[15px] min-[380px]:text-[17px] font-extrabold text-white truncate">Popular Right Now</h2>
                {activeCat && (
                  <button onClick={() => setActiveCat(null)} className="ml-auto min-h-[44px] px-2 -mr-2 text-[12px] font-bold text-purple-300 shrink-0">
                    Clear ✕
                  </button>
                )}
              </div>
              <div
                className="channel-filter-row"
                role="region"
                aria-label="Channel categories, scroll horizontally for more"
                tabIndex={0}
                onKeyDown={(e) => {
                  const el = e.currentTarget
                  if (e.key === 'ArrowRight') { e.preventDefault(); el.scrollBy({ left: 180, behavior: 'smooth' }) }
                  if (e.key === 'ArrowLeft') { e.preventDefault(); el.scrollBy({ left: -180, behavior: 'smooth' }) }
                  if (e.key === 'Home') { e.preventDefault(); el.scrollTo({ left: 0, behavior: 'smooth' }) }
                  if (e.key === 'End') { e.preventDefault(); el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' }) }
                }}
              >
                {CATEGORIES.map((cat) => {
                  const Icon = cat.icon
                  const active = activeCat === cat.id
                  const count = channels.filter((c: any) => matchesCat(c, cat.id)).length
                  return (
                    <button
                      key={cat.id}
                      aria-pressed={active}
                      onClick={() => {
                        if (active) setActiveCat(null)
                        else { setActiveCat(cat.id); setQuery('') }
                      }}
                      className={`channel-category-filter shrink-0 min-h-[44px] flex items-center gap-1.5 px-3 min-[380px]:px-4 py-2 min-[380px]:py-2.5 rounded-full text-[13px] font-bold transition-all active:scale-95 whitespace-nowrap ${active ? 'channel-category-active' : ''}`}

                    >
                      <Icon className="w-4 h-4" /> <span>{cat.label}</span>
                      {count > 0 && (
                        <span className="channel-count-badge text-[11px] font-bold px-1.5 py-0.5 rounded-full">{count}</span>
                      )}
                    </button>
                  )
                })}
                <button onClick={() => setTab('all')} className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center text-slate-300" style={{ background: 'rgba(255,255,255,0.05)' }} aria-label="More categories">
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            </section>
            {restChannels.length > 0 && (
            <section id="all-channels">
              <div className="flex items-center gap-1.5 px-4 pb-1">
                <Compass className="w-3.5 h-3.5 text-primary" />
                <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-tertiary">All channels</p>
              </div>
              <div className="px-3">
                {sortList(restChannels.filter((c: any) => matchesCat(c, activeCat))).map((c: any) => <ChannelRow key={c.id} c={c} />)}
              </div>
            </section>
            )}
          </div>
        )}
      </div>

      {/* Per-card action sheet (3-dot on trending cards) */}
      {cardMenu && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={() => setCardMenu(null)}>
          <div ref={cardMenuRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Options for ${cardMenu.name}`} className="bg-card border border-border rounded-t-3xl sm:rounded-3xl w-full sm:max-w-sm p-3 animate-slide-up" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 px-2 py-2">
              <div className="w-11 h-11 rounded-full flex items-center justify-center text-white font-extrabold shrink-0 overflow-hidden" style={avatarStyleOf(cardMenu)}>
                {cardMenu.avatar_url ? <img src={cardMenu.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(cardMenu.name)}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-bold truncate text-[15px]">{cardMenu.name}</p>
                <p className="text-xs text-muted-foreground truncate">{compactPlural(cardMenu.follower_count ?? 0, 'follower')} · {compactPlural(cardMenu.post_count ?? 0, 'post')}</p>
              </div>
              <button onClick={() => setCardMenu(null)} className="p-2 rounded-full hover:bg-muted touch-44" aria-label="Close options">
                <X className="w-5 h-5" />
              </button>
            </div>
            {!cardMenu.is_owner && (
              <button onClick={() => { const c = cardMenu; setCardMenu(null); follow(c.id, !c.followed) }} className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted flex items-center gap-2.5 text-sm min-h-[44px]">
                {cardMenu.followed ? <Check className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                {cardMenu.followed ? 'Unfollow' : 'Follow'}
              </button>
            )}
            <button onClick={() => { const c = cardMenu; setCardMenu(null); tapCard(c) }} className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted flex items-center gap-2.5 text-sm min-h-[44px]">
              <ChevronRight className="w-4 h-4" /> {cardMenu.followed || cardMenu.is_owner ? 'Open channel' : 'Follow & open'}
            </button>
            <button onClick={() => { toggleMute(cardMenu.id); setCardMenu(null) }} className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted flex items-center gap-2.5 text-sm min-h-[44px]">
              {mutedMap[cardMenu.id] ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
              {mutedMap[cardMenu.id] ? 'Unmute' : 'Mute'}
            </button>
            <button onClick={() => copyChannelLink(cardMenu)} className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted flex items-center gap-2.5 text-sm min-h-[44px]">
              <Link2 className="w-4 h-4" /> Copy invite link
            </button>
            {cardMenu.is_owner && (
              <button onClick={() => { const id = cardMenu.id; setCardMenu(null); remove(id) }} className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-muted text-destructive flex items-center gap-2.5 text-sm min-h-[44px]">
                <Trash2 className="w-4 h-4" /> Delete channel
              </button>
            )}
          </div>
        </div>
      )}

      {/* Create wizard */}
      {wizard && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4" onClick={() => !creating && setWizard(null)}>
          <div ref={wizardRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="new-channel-title" className="bg-card border border-border rounded-t-3xl sm:rounded-3xl w-full sm:max-w-md p-5 animate-slide-up max-h-[90dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-1">
              <h2 id="new-channel-title" className="font-bold text-[17px] tracking-tight">New channel</h2>
              <button onClick={() => !creating && setWizard(null)} className="p-2 rounded-full hover:bg-muted touch-44" aria-label="Close new channel">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex items-center gap-1.5 mb-4" aria-hidden="true">
              {[1, 2, 3].map((s) => (
                <span key={s} className={`h-1 flex-1 rounded-full transition-all ${wizard.step >= s ? 'gradient-primary' : 'bg-muted'}`} />
              ))}
            </div>
            <p className="text-xs text-tertiary font-semibold uppercase tracking-wider mb-2">
              {wizard.step === 1 ? '01 · Name & icon' : wizard.step === 2 ? '02 · Theme & details' : '03 · Review'}
            </p>
            {wizard.step === 1 && (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <span className="relative shrink-0">
                    <span className="w-14 h-14 rounded-2xl flex items-center justify-center text-white text-xl font-extrabold shadow-lg overflow-hidden flex" style={(() => { const t = AVATAR_THEMES.find((x) => x.id === wizard.avatar_theme); return t ? { background: `linear-gradient(135deg, ${t.c1}, ${t.c2})` } : { background: 'linear-gradient(135deg,#7c5cfc,#22d3ee)' } })()}>
                      {wizard.avatar_url ? <img src={wizard.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(wizard.name || '?')}
                    </span>
                    {wizard.icon && (
                      <span className="absolute -bottom-1.5 -right-1.5 w-7 h-7 rounded-full flex items-center justify-center text-[16px] pointer-events-none" style={{ background: '#14142a', border: '2px solid rgba(255,255,255,0.3)' }}>
                        {wizard.icon}
                      </span>
                    )}
                  </span>
                  <input
                    autoFocus
                    value={wizard.name}
                    onChange={(e) => setWizard({ ...wizard, name: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter' && wizard.name.trim()) setWizard({ ...wizard, step: 2 }) }}
                    placeholder="Channel name"
                    aria-label="Channel name"
                    maxLength={100}
                    className="flex-1 min-w-0 min-h-[44px] px-4 py-2.5 rounded-xl border outline-none text-base"
                    style={fieldStyle}
                  />
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Logo emoji — logo-keela side kaatum</p>
                  <div className="grid grid-cols-8 gap-1.5 max-h-32 overflow-y-auto pr-0.5">
                    {CHANNEL_ICONS.map((em) => (
                      <button key={em} onClick={() => setWizard((w) => { if (!w) return w; const icon = w.icon === em ? '' : em; const auto = ICON_CATEGORY[icon]; return { ...w, icon, category: w.category || auto || '' } })} className={`text-2xl p-2 rounded-xl transition-all active:scale-90 min-h-[48px] flex items-center justify-center ${wizard.icon === em ? 'ring-2 ring-primary' : 'hover:bg-muted'}`} style={wizard.icon === em ? { background: 'rgba(var(--accent-rgb),0.15)' } : undefined} aria-label={`Logo emoji ${em}`}>
                        {em}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Category</p>
                  <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                    {[{ id: '', label: 'General' }, ...CATEGORIES.map((k) => ({ id: k.id, label: `${k.emoji} ${k.label}` }))].map((o) => (
                      <button key={o.id || 'none'} onClick={() => setWizard({ ...wizard, category: o.id })} aria-pressed={wizard.category === o.id} className={`shrink-0 px-3 py-2 rounded-full text-xs font-bold transition-all active:scale-95 min-h-[44px] ${wizard.category === o.id ? 'text-white' : 'bg-muted text-muted-foreground'}`} style={wizard.category === o.id ? { background: 'linear-gradient(90deg,#4f46e5,#d946ef)' } : undefined}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Logo style — inbuilt</p>
                  <div className="grid grid-cols-8 gap-1.5">
                    {AVATAR_THEMES.map((t) => (
                      <button key={t.id} onClick={() => setWizard({ ...wizard, avatar_theme: wizard.avatar_theme === t.id ? '' : t.id })} className={`w-full aspect-square rounded-full transition-all active:scale-90 ${wizard.avatar_theme === t.id ? 'ring-2 ring-primary ring-offset-2 ring-offset-transparent' : 'hover:opacity-90'}`} style={{ background: `linear-gradient(135deg, ${t.c1}, ${t.c2})` }} title={t.id} aria-label={`Logo style ${t.id}`} />
                    ))}
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Logo templates — one tap sample</p>
                  <div className="grid grid-cols-3 gap-2">
                    {LOGO_TEMPLATES.map((t) => (
                      <button key={t.name} onClick={() => setWizard({ ...wizard, icon: t.icon, cover_theme: t.cover, cover_url: '', avatar_theme: t.avatar, category: wizard.category || ICON_CATEGORY[t.icon] || '' })} className="rounded-xl overflow-hidden border border-subtle hover:border-primary/50 transition-all active:scale-95 text-left">
                        <span className="h-10 block" style={{ backgroundImage: `url(${CHANNEL_THEMES.find((x) => x.id === t.cover)?.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }} />
                        <span className="p-1.5 flex items-center gap-1.5" style={{ background: 'rgba(20,20,42,0.9)' }}>
                          <span className="text-lg leading-none">{t.icon}</span>
                          <span className="text-[11px] font-bold truncate">{t.name}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => document.getElementById('wizard-avatar-input')?.click()} disabled={uploadingAvatar} className="px-3 py-2 rounded-xl bg-muted text-xs font-semibold disabled:opacity-50 min-h-[44px]">
                    {uploadingAvatar ? 'Uploading…' : wizard.avatar_url ? 'Change photo' : 'Upload photo'}
                  </button>
                  {wizard.avatar_url && (
                    <button onClick={() => setWizard({ ...wizard, avatar_url: '' })} className="px-3 py-2 rounded-xl text-xs text-destructive hover:bg-muted min-h-[44px]">Remove</button>
                  )}
                  <input id="wizard-avatar-input" type="file" accept="image/*" className="hidden" hidden style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadChannelImage(f, 'avatar'); e.target.value = '' }} />
                </div>
              </div>
            )}
            {wizard.step === 2 && (
              <div className="space-y-3">
                <input
                  autoFocus
                  value={wizard.desc}
                  onChange={(e) => setWizard({ ...wizard, desc: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') setWizard({ ...wizard, step: 3 }) }}
                  placeholder="What is this channel about?"
                  aria-label="Channel description"
                  maxLength={500}
                  className="w-full px-4 py-2.5 rounded-xl border outline-none text-sm"
                  style={fieldStyle}
                />
                <div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5">Cover theme — image (inbuilt)</p>
                  <div className="grid grid-cols-4 gap-2">
                    {CHANNEL_THEMES.map((t) => (
                      <button key={t.id} onClick={() => setWizard({ ...wizard, cover_theme: wizard.cover_theme === t.id ? '' : t.id, cover_url: '' })} className={`h-14 rounded-xl overflow-hidden transition-all active:scale-95 ${wizard.cover_theme === t.id && !wizard.cover_url ? 'ring-2 ring-primary' : 'hover:opacity-90'}`} title={t.name} aria-label={`Theme ${t.name}`}>
                        <img src={t.url} alt={t.name} loading="lazy" className="w-full h-full object-cover" />
                      </button>
                    ))}
                  </div>
                  <p className="text-xs font-semibold text-muted-foreground mb-1.5 mt-3">Inbuilt art — offline (no photo)</p>
                  <div className="grid grid-cols-4 gap-2">
                    {COVERS.map((g, i) => (
                      <button key={`art-${i}`} onClick={() => setWizard({ ...wizard, cover_theme: wizard.cover_theme === `art-${i}` ? '' : `art-${i}`, cover_url: '' })} className={`h-12 rounded-xl transition-all active:scale-95 ${wizard.cover_theme === `art-${i}` ? 'ring-2 ring-primary' : 'hover:opacity-90'}`} style={{ background: `linear-gradient(120deg, ${g[0]}, ${g[1]})` }} title={`Art ${i + 1}`} aria-label={`Inbuilt art ${i + 1}`} />
                    ))}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button onClick={() => document.getElementById('wizard-cover-input')?.click()} disabled={uploadingAvatar} className="px-3 py-2 rounded-xl bg-muted text-xs font-semibold disabled:opacity-50 min-h-[44px]">
                    {uploadingAvatar ? 'Uploading…' : wizard.cover_url ? 'Change cover' : 'Upload cover'}
                  </button>
                  {wizard.cover_url && (
                    <button onClick={() => setWizard({ ...wizard, cover_url: '' })} className="px-3 py-2 rounded-xl text-xs text-destructive hover:bg-muted min-h-[44px]">Remove</button>
                  )}
                  <input id="wizard-cover-input" type="file" accept="image/*" className="hidden" hidden style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadChannelImage(f, 'cover'); e.target.value = '' }} />
                </div>
                {wizard.cover_url && <img src={wizard.cover_url} alt="" className="w-full h-20 object-cover rounded-xl" />}
              </div>
            )}
            {wizard.step === 3 && (
              <div className="rounded-2xl bg-elevated border border-subtle overflow-hidden">
                <div className="h-16" style={(() => {
                  if (wizard.cover_url) return { backgroundImage: `url(${wizard.cover_url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                  const t = CHANNEL_THEMES.find((x) => x.id === wizard.cover_theme)
                  if (t) return { backgroundImage: `url(${t.url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                  const g = artOf(wizard.cover_theme)
                  if (g) return { background: `linear-gradient(120deg, ${g[0]}, ${g[1]})` }
                  return { backgroundImage: `url(${CHANNEL_THEMES[0].url})`, backgroundSize: 'cover', backgroundPosition: 'center' }
                })()} />
                <div className="p-4 flex items-center gap-3">
                  <span className="relative shrink-0">
                    <span className="w-12 h-12 rounded-2xl flex items-center justify-center text-white text-lg font-extrabold overflow-hidden flex" style={(() => { const t = AVATAR_THEMES.find((x) => x.id === wizard.avatar_theme); return t ? { background: `linear-gradient(135deg, ${t.c1}, ${t.c2})` } : { background: 'linear-gradient(135deg,#7c5cfc,#22d3ee)' } })()}>
                      {wizard.avatar_url ? <img src={wizard.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(wizard.name || '?')}
                    </span>
                    {wizard.icon && (
                      <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full flex items-center justify-center text-[14px] pointer-events-none" style={{ background: '#14142a', border: '2px solid rgba(255,255,255,0.3)' }}>
                        {wizard.icon}
                      </span>
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="font-bold truncate">{wizard.name}</p>
                    <p className="text-xs text-muted-foreground truncate">{wizard.desc || 'No description'}</p>
                    <p className="text-[11px] text-tertiary mt-0.5">One-way feed · only you can post{wizard.category ? ` · ${CATEGORIES.find((k) => k.id === wizard.category)?.label || ''}` : ''}</p>
                  </div>
                </div>
              </div>
            )}
            {msg && wizard.step === 1 && <p className="text-xs text-muted-foreground mt-2">{msg}</p>}
            <div className="flex gap-2 mt-4">
              {wizard.step > 1 && (
                <button onClick={() => setWizard({ ...wizard, step: wizard.step - 1 })} disabled={creating} className="px-4 py-2.5 rounded-xl bg-muted text-sm font-medium disabled:opacity-50">
                  Back
                </button>
              )}
              {wizard.step < 3 ? (
                <button
                  onClick={() => wizard.name.trim() && setWizard({ ...wizard, step: wizard.step + 1 })}
                  disabled={!wizard.name.trim()}
                  className="flex-1 py-2.5 rounded-xl btn-primary text-sm font-semibold disabled:opacity-50"
                >
                  Continue
                </button>
              ) : (
                <button onClick={create} disabled={creating} className="flex-1 py-2.5 rounded-xl btn-primary text-sm font-semibold disabled:opacity-50">
                  {creating ? 'Creating…' : 'Create channel'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )

  /* ── Shared channel row ── */
  function ChannelRow({ c }: { c: any }) {
    const canOpen = c.followed || c.is_owner
    const cIcon = channelIcon(c)
    const cCat = CATEGORIES.find((k) => k.id === categoryOf(c))
    return (
      <div className="flex items-center gap-3 px-1 py-2.5 border-b border-[var(--k-border)]/60 last:border-0">
        <span className="relative shrink-0">
          <button onClick={() => tapCard(c)} className="w-12 h-12 rounded-full flex items-center justify-center text-white text-lg font-extrabold shadow ring-2 ring-[var(--k-border)] transition-transform active:scale-95 overflow-hidden" style={avatarStyleOf(c)} aria-label={canOpen ? `Open ${c.name}` : `Follow ${c.name}`}>
            {c.avatar_url ? <img src={c.avatar_url} alt="" className="w-full h-full object-cover" /> : avatarLetter(c.name)}
          </button>
          {cIcon && (
            <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full flex items-center justify-center text-[12px] pointer-events-none" style={{ background: '#0d0d24', border: '1.5px solid rgba(255,255,255,0.3)' }}>
              {cIcon}
            </span>
          )}
        </span>
        <button onClick={() => tapCard(c)} className="flex-1 min-w-0 text-left">
          <p className="text-[15px] font-semibold flex items-center gap-1 truncate tracking-tight">
            <span className="truncate">{c.name}</span>
            {c.is_owner && <BadgeCheck className="w-4 h-4 text-sky-500 shrink-0" />}
          </p>
          <p className="text-[13px] text-muted-foreground truncate mt-px">
            {c.description || compactPlural(c.follower_count ?? 0, 'follower')}
          </p>
          <p className="text-xs text-tertiary mt-px flex items-center gap-1.5">
            <span>{compactPlural(c.follower_count ?? 0, 'follower')} · {compactPlural(c.post_count ?? 0, 'post')}</span>
            {cCat && <span className="px-1.5 py-0.5 rounded-full font-bold" style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)' }}>{cCat.emoji} {cCat.label}</span>}
          </p>
        </button>
        {!c.is_owner ? (
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              onClick={() => toggleMute(c.id)}
              className={`p-2 rounded-full hover:bg-muted transition-all active:scale-90 touch-44 ${mutedMap[c.id] ? 'text-tertiary' : 'text-primary'}`}
              aria-label={mutedMap[c.id] ? `Unmute ${c.name}` : `Mute ${c.name}`}
              aria-pressed={!!mutedMap[c.id]}
            >
              {mutedMap[c.id] ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
            </button>
            {followBtn(c)}
          </div>
        ) : (
          <button onClick={() => remove(c.id)} className="p-2 rounded-full hover:bg-muted transition-colors touch-44 text-tertiary shrink-0" aria-label="Delete channel">
            <Trash2 className="w-4 h-4" />
          </button>
        )}
        {canOpen && <ChevronRight className="w-4 h-4 text-tertiary shrink-0 opacity-60" />}
      </div>
    )
  }
}
