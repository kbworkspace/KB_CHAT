import { useEffect, useMemo, useRef, useState } from 'react'
import { handleMenuKeyDown } from '../utils/menuKeyboard'
import { swipeTabHandlers } from '../utils/motion'
import { LongPressable } from './LongPressable'
import {
  ChevronRight,
  Megaphone,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Send,
  Trash2,
  Unlink,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import { communityApi } from '../services/api'
import { PanelHeader, BackButton, CloseButton, DialogHeader } from './PanelHeader'
import { useAuthStore } from '../store/auth'
import { useFocusTrap } from '../hooks/useDismiss'
import { formatTime, plural } from '../utils/format'
import { prettyPreview } from '../utils/messageEffects'
import {
  communityRole,
  communityStats,
  groupCommunities,
  normalizeCommunities,
  normalizeCommunity,
  peopleLabel,
  validateCommunityForm,
  visibilityLabel,
  type Community,
  type CommunityFilter,
} from '../utils/communities'

/**
 * Communities — Phase 9 premium redesign.
 *
 * Honest scope: the backend returns only communities you own or reach
 * through a linked group. There is no public discovery, join/leave,
 * invite, category, privacy, or role system, so none is presented.
 * Owners can create/edit/delete, link/unlink their groups, and announce
 * to every linked group. Members read announcements and open groups.
 */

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
  error: string | null
  busy: boolean
}

interface ConfirmState {
  kind: 'delete' | 'unlink'
  groupId?: number
  groupTitle?: string
  error: string | null
  busy: boolean
}

const errorText = (e: any, fallback: string) =>
  e?.response?.data?.message || e?.response?.data?.detail || fallback

export function CommunitiesPanel({
  onClose,
  conversations,
  onOpenChat,
}: {
  onClose: () => void
  conversations: any[]
  onOpenChat: (id: number) => void
}) {
  const { user } = useAuthStore()
  const [lists, setLists] = useState<Community[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [refreshError, setRefreshError] = useState(false)
  const [filter, setFilter] = useState<CommunityFilter>('all')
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
  const [showAllMembers, setShowAllMembers] = useState(false)

  const loadSeq = useRef(0)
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
  const announceRefs = useRef<Record<number, HTMLTextAreaElement | null>>({})

  useFocusTrap(formRef, !!form)
  useFocusTrap(confirmRef, !!confirmState)
  useFocusTrap(pickerRef, pickerOpen)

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
    setLoading(true)
    communityApi
      .list()
      .then((r: any) => {
        if (seq !== loadSeq.current) return
        if (r?.success) {
          setLists(normalizeCommunities(r.data))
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

  const convById = useMemo(() => {
    const m = new Map<number, any>()
    for (const c of conversations || []) if (c?.id != null) m.set(c.id, c)
    return m
  }, [conversations])

  const openData = lists.find((c) => c.id === openId) || null
  const sections = useMemo(
    () => groupCommunities(lists, user?.id, query, filter, convById),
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
      if (confirmState) {
        if (confirmState.busy) return
        e.preventDefault(); e.stopPropagation(); closeConfirm()
      } else if (form) {
        if (form.busy) return
        e.preventDefault(); e.stopPropagation(); closeForm()
      } else if (pickerOpen) {
        if (pickerBusyId != null) return
        e.preventDefault(); e.stopPropagation(); closePicker()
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

  const loadThread = (id: number) => {
    setThreadLoading((t) => ({ ...t, [id]: true }))
    setThreadError((t) => ({ ...t, [id]: false }))
    communityApi
      .announcements(id)
      .then((r: any) => {
        if (r?.success) setThreads((t) => ({ ...t, [id]: Array.isArray(r.data) ? r.data : [] }))
        else setThreadError((t) => ({ ...t, [id]: true }))
      })
      .catch(() => setThreadError((t) => ({ ...t, [id]: true })))
      .finally(() => setThreadLoading((t) => ({ ...t, [id]: false })))
  }

  const openCommunity = (c: Community) => {
    openerRef.current = c.id
    setOpenId(c.id)
    setDetailTab('home')
    setMenuOpen(false)
    setPickerOpen(false)
    setShowAllMembers(false)
    setAnnounceError(null)
    loadThread(c.id)
  }

  const submitForm = async () => {
    if (!form || form.busy) return
    const invalid = validateCommunityForm(form.name, form.desc)
    if (invalid) {
      setForm({ ...form, error: invalid })
      return
    }
    setForm({ ...form, busy: true, error: null })
    try {
      const payload = { name: form.name.trim(), description: form.desc.trim() || undefined }
      const r = form.mode === 'create'
        ? await communityApi.create(payload)
        : await communityApi.update(form.id!, {
            name: payload.name,
            description: form.desc.trim() || null,
          })
      const saved = normalizeCommunity(r?.data)
      if (!r?.success || !saved) {
        setForm({ ...form, busy: false, error: r?.message || 'Could not save this community.' })
        return
      }
      setLists((l) =>
        form.mode === 'create'
          ? [saved, ...l.filter((x) => x.id !== saved.id)]
          : l.map((x) => (x.id === saved.id ? saved : x)),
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
        if (r && r.success === false) throw new Error(r.message || 'Failed')
        setLists((l) => l.filter((x) => x.id !== openData.id))
        setConfirmState(null)
        setNotice({ kind: 'status', text: `Deleted “${openData.name}”. Its groups were not changed.` })
        closeDetail()
        requestAnimationFrame(() => {
          document.querySelector<HTMLElement>('.communities-create-btn')?.focus({ preventScroll: true })
        })
      } else {
        const r = await communityApi.removeGroup(openData.id, confirmState.groupId!)
        const saved = normalizeCommunity(r?.data)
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
        error: errorText(e, confirmState.kind === 'delete' ? 'Could not delete this community.' : 'Could not unlink this group.'),
      })
    }
  }

  const addGroup = async (convId: number) => {
    if (!openData || pickerBusyId != null) return
    setPickerBusyId(convId)
    setPickerError(null)
    try {
      const r = await communityApi.addGroup(openData.id, convId)
      const saved = normalizeCommunity(r?.data)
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

  const announce = async (c: Community) => {
    const content = (drafts[c.id] || '').trim()
    if (!content || sendingId != null || c.groups.length === 0) return
    setSendingId(c.id)
    setAnnounceError(null)
    try {
      const r = await communityApi.announce(c.id, content)
      if (!r?.success) throw new Error(r?.message || 'Failed')
      const reached = Array.isArray(r.data?.reached) ? r.data.reached.length : 0
      setDrafts((d) => ({ ...d, [c.id]: '' }))
      requestAnimationFrame(() => {
        const ta = announceRefs.current[c.id]
        if (ta) ta.style.height = 'auto'
      })
      setNotice({
        kind: 'status',
        text: reached > 0
          ? `Announcement sent to ${plural(reached, 'group')}.`
          : 'No linked group received the announcement.',
      })
      loadThread(c.id)
    } catch (e: any) {
      setAnnounceError(errorText(e, 'Could not send the announcement. Your text is still here.'))
    } finally {
      setSendingId(null)
    }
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

  const formInvalid = form ? validateCommunityForm(form.name, form.desc) : null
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
        <p className="sr-only">An umbrella over your groups, with announcements to all of them.</p>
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

  const confirmDialog = confirmState && openData && (
    <div className="communities-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !confirmState.busy) closeConfirm() }}>
      <div ref={confirmRef} className="communities-dialog communities-dialog-small" role="alertdialog" aria-modal="true" aria-labelledby="community-confirm-title" aria-describedby="community-confirm-desc" tabIndex={-1}>
        <h2 id="community-confirm-title">
          {confirmState.kind === 'delete' ? `Delete “${openData.name}”?` : `Unlink “${confirmState.groupTitle || 'Group'}”?`}
        </h2>
        <p id="community-confirm-desc" className="communities-dialog-copy">
          {confirmState.kind === 'delete'
            ? 'The community and its group links will be removed. The groups and their messages stay untouched.'
            : 'This group will no longer be part of the community and will stop receiving its announcements. The group itself stays untouched.'}
        </p>
        {confirmState.error && <p className="communities-inline-error" role="alert">{confirmState.error}</p>}
        <div className="communities-dialog-actions">
          <button type="button" className="communities-secondary-btn" disabled={confirmState.busy} onClick={closeConfirm}>Cancel</button>
          <button type="button" className="communities-danger-btn" disabled={confirmState.busy} onClick={runConfirm}>
            {confirmState.busy ? 'Working…' : confirmState.kind === 'delete' ? 'Delete community' : 'Unlink group'}
          </button>
        </div>
      </div>
    </div>
  )

  /* ═══════════ DETAIL ═══════════ */
  if (openData) {
    const c = openData
    const role = communityRole(c, user?.id)
    const isOwner = role === 'owner'
    const st = communityStats(c, convById)
    const members = [...st.knownMembers].sort((a, b) =>
      String(a.display_name || a.username || '').localeCompare(String(b.display_name || b.username || '')),
    )
    const onlineMembers = members.filter((m: any) => m.is_online)
    const linkedIds = new Set(c.groups.map((g) => g.id))
    const linkable = myGroups
      .filter((g: any) => !linkedIds.has(g.id))
      .filter((g: any) => (g.title || 'Group').toLowerCase().includes(pickerQuery.trim().toLowerCase()))
    const activity = c.groups
      .map((g) => ({ g, conv: convById.get(g.id) }))
      .filter(({ conv }) => conv?.last_message)
      .sort((a, b) => String(b.conv.last_message.created_at || '').localeCompare(String(a.conv.last_message.created_at || '')))
      .slice(0, 5)
    const visibleMembers = showAllMembers ? members : members.slice(0, 50)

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
          {isOwner && (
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

    const memberRow = (m: any) => (
      <li key={m.user_id} className="communities-member-row">
        <span className="communities-member-avatar-wrap">
          {avatar(m.display_name || m.username || '?', m.avatar_url, 'sm')}
          {m.is_online && <span className="communities-online-dot" aria-label="Online" />}
        </span>
        <span className="communities-row-text">
          <span className="communities-member-name">{m.display_name || m.username || 'Member'}</span>
          {m.username && m.display_name !== m.username && <span className="communities-row-meta">@{m.username}</span>}
        </span>
        {m.user_id === c.owner_id && <span className="communities-pill">Owner</span>}
        {m.user_id === user?.id && <span className="communities-pill communities-pill-quiet">You</span>}
        {m.is_online && <span className="communities-online-label">Online</span>}
      </li>
    )

    return (
      <section className="communities-panel" aria-label={`Community ${c.name}`}>
        <PanelHeader
          title={c.name}
          description="Community"
          leading={<BackButton label="Back to communities" onClick={closeDetail} />}
          actions={<>
          {isOwner && (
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
                    <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); openForm({ mode: 'edit', id: c.id, name: c.name, desc: c.description || '', error: null, busy: false }, menuBtnRef.current) }}>
                      <Pencil className="w-4 h-4" /> Edit community
                    </button>
                    <button type="button" role="menuitem" className="communities-menu-danger" onClick={() => { setMenuOpen(false); openConfirm({ kind: 'delete', error: null, busy: false }, menuBtnRef.current) }}>
                      <Trash2 className="w-4 h-4" /> Delete community
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
          </>}
        />

        <div className="communities-scroll">
          <div className="communities-hero communities-hero-compact">
            {avatar(c.name, null, 'md', `community-avatar-${c.id}`)}
            <div className="communities-hero-text">
              <h1>{c.name}</h1>
              <p>{c.description || 'No description yet.'}</p>
              <div className="communities-hero-meta">
                <span className="communities-pill">{isOwner ? 'Owner' : 'Member'}</span>
                <span>{plural(st.groups, 'group')} · {peopleLabel(st)}</span>
                {st.knownOnline > 0 && <span>{plural(st.knownOnline, 'member')} online</span>}
              </div>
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
                onClick={() => setDetailTab(t.id)}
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
                  {(threads[c.id]?.length ?? 0) > 0 && <span>{threads[c.id].length}</span>}
                </div>
                <div className="communities-thread" aria-label="Announcement thread" aria-live="polite" aria-busy={!!threadLoading[c.id]}>
                  {threadLoading[c.id] ? (
                    <div className="communities-thread-skeleton" role="status" aria-label="Loading announcements">
                      <span /><span /><span />
                    </div>
                  ) : threadError[c.id] ? (
                    <div className="communities-inline-state" role="alert">
                      <p>Couldn’t load announcements.</p>
                      <button type="button" onClick={() => loadThread(c.id)}>Try again</button>
                    </div>
                  ) : (threads[c.id] || []).length === 0 ? (
                    <p className="communities-quiet">
                      No announcements yet. {isOwner ? 'Your announcements appear here and in every linked group.' : 'Owner announcements will appear here.'}
                    </p>
                  ) : (
                    (threads[c.id] || []).map((a: any) => {
                      const mine = user && a.sender_id === user.id
                      const meta = [(a.groups?.length ?? 0) > 1 ? plural(a.groups.length, 'group') : '', fmtDay(a.created_at)].filter(Boolean).join(' · ')
                      return (
                        <div key={a.id} className={`communities-bubble-row ${mine ? 'communities-bubble-mine' : ''}`}>
                          <div className="communities-bubble">
                            {!mine && (a.sender_display_name || a.sender_username) && (
                              <p className="communities-bubble-sender">{a.sender_display_name || a.sender_username}</p>
                            )}
                            <p>{a.text}</p>
                            {meta && <time>{meta}</time>}
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
                {isOwner ? (
                  st.groups === 0 ? (
                    <div className="communities-callout">
                      <p>Add a group first — announcements are sent into linked groups.</p>
                      <button type="button" onClick={() => setDetailTab('groups')}>Add a group</button>
                    </div>
                  ) : (
                    <>
                      <div className="communities-composer">
                        <textarea
                          ref={(el) => { announceRefs.current[c.id] = el }}
                          value={drafts[c.id] || ''}
                          rows={1}
                          maxLength={2000}
                          aria-label="Write an announcement"
                          placeholder={`Announce to ${plural(st.groups, 'group')}…`}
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
                        Sends to {plural(st.groups, 'linked group')} · {(drafts[c.id] || '').trim().length}/2000
                      </p>
                      {announceError && <p className="communities-inline-error" role="alert">{announceError}</p>}
                    </>
                  )
                ) : (
                  <p className="communities-readonly">
                    <Megaphone className="w-4 h-4" /> Only the community owner can send announcements here.
                  </p>
                )}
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
              {c.groups.length === 0 ? (
                <div className="communities-empty">
                  <Users className="w-7 h-7" />
                  <h2>No groups linked yet</h2>
                  <p>{isOwner ? 'Link one of your groups so announcements reach its members.' : 'The owner has not linked any groups yet.'}</p>
                </div>
              ) : (
                <ul className="communities-group-list">{c.groups.map(groupRow)}</ul>
              )}
              {isOwner && (
                <button
                  type="button"
                  className="communities-add-group-btn"
                  onClick={(e) => openPicker(e.currentTarget)}
                >
                  <UserPlus className="w-5 h-5" /> Add one of your groups
                </button>
              )}
              {!isOwner && (
                <p className="communities-quiet">Only the owner can link or unlink groups.</p>
              )}
            </div>
          )}

          {detailTab === 'members' && (
            <div role="tabpanel" id="community-panel-members" aria-labelledby="community-tab-members" className="communities-detail-body">
              <p className="communities-quiet">
                People found in this community’s linked groups.
                {!st.rosterComplete && ' This list may be incomplete until those groups load in your chat list.'}
              </p>
              {members.length === 0 ? (
                <div className="communities-empty">
                  <Users className="w-7 h-7" />
                  <h2>No member info yet</h2>
                  <p>Open a linked group to sync its roster, then come back.</p>
                </div>
              ) : (
                <>
                  {onlineMembers.length > 0 && (
                    <section aria-labelledby="community-online-title">
                      <div className="communities-section-head">
                        <h2 id="community-online-title">Online now</h2>
                        <span>{onlineMembers.length}</span>
                      </div>
                      <ul className="communities-list-card">{onlineMembers.slice(0, 10).map(memberRow)}</ul>
                    </section>
                  )}
                  <section aria-labelledby="community-members-title">
                    <div className="communities-section-head">
                      <h2 id="community-members-title">All members</h2>
                      <span>{members.length}</span>
                    </div>
                    <ul className="communities-list-card">{visibleMembers.map(memberRow)}</ul>
                    {members.length > 50 && (
                      <button type="button" className="communities-show-all" onClick={() => setShowAllMembers((v) => !v)}>
                        {showAllMembers ? 'Show fewer members' : `Show all ${members.length} members`}
                      </button>
                    )}
                  </section>
                </>
              )}
            </div>
          )}

          {detailTab === 'about' && (
            <div role="tabpanel" id="community-panel-about" aria-labelledby="community-tab-about" className="communities-detail-body">
              <div className="communities-about-card">
                <h2>About</h2>
                <p>{c.description || 'No description yet.'}</p>
                <dl>
                  <div><dt>Your role</dt><dd>{isOwner ? 'Owner' : 'Member'}</dd></div>
                  <div><dt>Visibility</dt><dd>{visibilityLabel(role)}</dd></div>
                  <div><dt>Groups</dt><dd>{st.groups}</dd></div>
                  <div><dt>People</dt><dd>{peopleLabel(st)}</dd></div>
                  {c.created_at && fmtDay(c.created_at) && (
                    <div><dt>Created</dt><dd>{fmtDay(c.created_at)}</dd></div>
                  )}
                </dl>
                <p className="communities-quiet">
                  There is no separate join button yet: people see this community when they own it or belong to a linked group.
                </p>
                {isOwner && (
                  <div className="communities-about-actions">
                    <button type="button" className="communities-secondary-btn" onClick={(e) => openForm({ mode: 'edit', id: c.id, name: c.name, desc: c.description || '', error: null, busy: false }, e.currentTarget)}>
                      <Pencil className="w-4 h-4" /> Edit community
                    </button>
                    <button type="button" className="communities-danger-outline-btn" onClick={(e) => openConfirm({ kind: 'delete', error: null, busy: false }, e.currentTarget)}>
                      <Trash2 className="w-4 h-4" /> Delete community
                    </button>
                  </div>
                )}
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
      </section>
    )
  }

  /* ═══════════ LIST ═══════════ */
  const communityCard = (c: Community) => {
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
          {avatar(c.name, null, 'lg', `community-avatar-${c.id}`)}
          <span className="communities-card-text">
            <span className="communities-card-title">
              <span>{c.name}</span>
              <span className="communities-pill">{role === 'owner' ? 'Owner' : 'Member'}</span>
            </span>
            <span className="communities-card-desc">{c.description || 'No description yet.'}</span>
            <span className="communities-card-meta">
              {st.knownMembers.length > 0 && memberCluster(st.knownMembers)}
              <span>
                {plural(st.groups, 'group')} · {peopleLabel(st)}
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

  const section = (title: string, rows: Community[]) =>
    rows.length > 0 && (
      <section key={title} aria-label={title}>
        <div className="communities-section-head">
          <h2>{title}</h2>
          <span>{rows.length}</span>
        </div>
        <ul className="communities-card-list">{rows.map(communityCard)}</ul>
      </section>
    )

  return (
    <section className="communities-panel" aria-label="Communities">
      <PanelHeader
        title="Communities"
        description="Groups you own or belong to, with announcements in one place"
        actions={<>
        <button
          type="button"
          className="communities-create-btn"
          onClick={(e) => openForm({ mode: 'create', name: '', desc: '', error: null, busy: false }, e.currentTarget)}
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
            placeholder="Search communities and groups"
            aria-label="Search communities and groups"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear search">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="communities-segmented" role="group" aria-label="Filter communities" {...swipeTabHandlers(['all', 'owned', 'joined'].indexOf(filter), 3, (i) => setFilter((['all', 'owned', 'joined'] as CommunityFilter[])[i]))}>
          {([
            ['all', 'All', lists.length],
            ['owned', 'Owned by you', ownedCount],
            ['joined', 'You’re in', joinedCount],
          ] as [CommunityFilter, string, number][]).map(([id, label, count]) => (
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

      <div className="communities-scroll" aria-busy={loading && lists.length === 0}>
        {loading && lists.length === 0 ? (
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
            <p>Create one and link your groups, or you’ll see a community here when you belong to one of its groups.</p>
            <button
              type="button"
              className="communities-primary-btn"
              onClick={(e) => openForm({ mode: 'create', name: '', desc: '', error: null, busy: false }, e.currentTarget)}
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
                  : 'Communities appear here when you belong to one of their linked groups.'}
            </p>
            <button
              type="button"
              className="communities-primary-btn"
              onClick={(e) => openForm({ mode: 'create', name: query.trim().slice(0, 100), desc: '', error: null, busy: false }, e.currentTarget)}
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
            {section('Owned by you', sections.owned)}
            {section('You’re in', sections.joined)}
          </div>
        )}
      </div>
      {formDialog}
    </section>
  )
}
