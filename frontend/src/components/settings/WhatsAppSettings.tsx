import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuthStore } from '../../store/auth'
import { useChatStore } from '../../store/chat'
import { useLockStore } from '../../store/lock'
import {
  extendedApi,
  sessionsApi,
  storageApi,
  usersApi,
  blockApi,
  broadcastApi,
  communityApi,
  convApi,
  backupApi,
} from '../../services/api'
import { wallpaperStyle, customWallpaperUrl } from '../../utils/wallpapers'
import { displayAbout } from '../../utils/aboutText'
import { settingsSearchMatches } from '../../utils/settingsSearch'
import { useEscapeKey, useFocusTrap } from '../../hooks/useDismiss'
import { useSettingsStore } from '../../store/settings'
import { BrandLogo } from '../BrandLogo'
import './phase50-settings.css'
import {
  Search,
  Pencil,
  X,
  LogOut,
  MonitorSmartphone,
  KeyRound,
  Lock,
  Users,
  Contact,
  MessageSquare,
  Palette,
  Megaphone,
  Bell,
  HardDrive,
  QrCode,
  ShieldCheck,
  Accessibility,
  Globe,
  HelpCircle,
  ShieldAlert,  Smartphone,
  Infinity as InfinityIcon,
  Trash,
  Trash2,
  Check,
  Copy,
  ChevronRight,
  Link2,
  Plus,
  Send,
  Info,
  Download,
} from 'lucide-react'
import PrivacyCenter from '../PrivacyCenter'
import { PanelHeader, BackButton, DialogHeader } from '../PanelHeader'
import { ConfirmDialog } from '../ConfirmDialog'
import QRProfile from '../QRProfile'
import { PwaInstallSection } from '../PwaInstallSection'
import { SecurityAlerts } from './SecurityAlerts'
import { FeedbackForm } from './FeedbackForm'
import { PasskeySettings } from './PasskeySettings'
import { AiModelPicker } from './AiModelPicker'
import {
  AppearanceSettings,
  NotificationSettings,
  PrivacyQuickSettings,
  AppLockSettings,
  SelectRow,
  ToggleRow,
  SectionLabel,
  DefaultTimerRow,
  LanguagePicker,
} from './shared'

/**
 * Single WhatsApp-structured settings UI shared by SettingsPage (route)
 * and SettingsPanel (in-chat sidebar). Every row expands inline to the
 * real, working controls — existing settings live in their correct
 * category, nothing is a dead mock.
 */

/* Phase 43: Settings chrome is English only. */
function useChrome() {
  return (s: string) => s
}

/* Phase 49: theme tokens, not hardcoded dark navy — the broadcast
   fields follow light/dark like every other settings field. */
const fieldStyle = {
  background: 'var(--bg-tertiary)',
  borderColor: 'var(--k-border)',
  color: 'var(--text-primary)',
  caretColor: 'var(--text-primary)',
} as const

/* ── Broadcast lists manager (real CRUD + send) ─────────────────── */
function BroadcastManager({ showSend }: { showSend: boolean }) {
  const [lists, setLists] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [usernames, setUsernames] = useState('')
  const [creating, setCreating] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [deleteId, setDeleteId] = useState<number | null>(null)
  /* Phase 48: sending a broadcast is confirmed first (list name +
     recipient count when the list carries it), Cancel focused. */
  const [sendConfirm, setSendConfirm] = useState<{ id: number; name: string; count: number | null } | null>(null)

  const load = () => {
    setLoading(true)
    setLoadError(false)
    broadcastApi
      .list()
      .then((r: any) => {
        if (r?.success) setLists(r.data || [])
        else setLoadError(true)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const create = async () => {
    if (!name.trim()) return setMsg('Name your list first')
    const member_usernames = usernames
      .split(/[\s,]+/)
      .map((u) => u.replace(/^@/, '').trim())
      .filter(Boolean)
    if (member_usernames.length === 0) return setMsg('Add at least one @username')
    setCreating(true)
    try {
      const r = await broadcastApi.create({ name: name.trim(), member_usernames })
      if (r?.success) {
        setLists((l) => [r.data, ...l])
        setName('')
        setUsernames('')
        setShowCreate(false)
        setMsg('Broadcast list created')
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    } finally {
      setCreating(false)
    }
  }

  const remove = async (id: number) => {
    try {
      const r: any = await broadcastApi.remove(id)
      if (r && r.success === false) { setDeleteId(null); setMsg(r.message || 'List could not be deleted'); return }
      setLists((l) => l.filter((x) => x.id !== id))
      setDeleteId(null)
      setMsg('Broadcast list deleted')
    } catch (e: any) {
      setDeleteId(null)
      setMsg(e.response?.data?.detail || e.response?.data?.message || 'List could not be deleted')
    }
  }

  const requestSend = (l: any) => {
    if (!(drafts[l.id] || '').trim() || sendingId) return
    const count = typeof l.member_count === 'number'
      ? l.member_count
      : Array.isArray(l.member_ids)
        ? l.member_ids.length
        : null
    setSendConfirm({ id: l.id, name: l.name || 'this list', count })
  }

  const send = async (id: number) => {
    const content = (drafts[id] || '').trim()
    if (!content || sendingId) return
    setSendingId(id)
    try {
      const r = await broadcastApi.send(id, content)
      if (r?.success) {
        setDrafts((d) => ({ ...d, [id]: '' }))
        setMsg(`Sent to ${r.data?.sent_to?.length ?? 0} chats`)
      } else setMsg(r?.message || 'Failed')
    } catch (e: any) {
      setMsg(e.response?.data?.message || e.response?.data?.detail || 'Failed')
    } finally {
      setSendingId(null)
    }
  }

  return (
    <div className="space-y-2">
      <button
        onClick={() => setShowCreate((v) => !v)}
        className="w-full min-h-[44px] py-2 rounded-xl bg-background border border-[var(--k-border)] text-xs font-medium hover:bg-muted transition-colors flex items-center justify-center gap-1.5"
      >
        <Plus className="w-3.5 h-3.5" /> New list
      </button>
      {showCreate && (
        <div className="space-y-2 rounded-xl border border-subtle p-2.5">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="List name (e.g. Family)"
            aria-label="Broadcast list name"
            maxLength={100}
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border outline-none text-base"
            style={fieldStyle}
          />
          <input
            value={usernames}
            onChange={(e) => setUsernames(e.target.value)}
            placeholder="@usernames, comma separated"
            aria-label="Broadcast list usernames"
            className="w-full min-h-[44px] px-3 py-2 rounded-xl border outline-none text-base"
            style={fieldStyle}
          />
          <button onClick={create} disabled={creating || !name.trim() || !usernames.trim()} className="w-full min-h-[44px] py-2 rounded-xl btn-primary text-sm font-medium disabled:opacity-50">
            {creating ? 'Creating…' : 'Create list'}
          </button>
        </div>
      )}
      {msg && <p role="status" aria-live="polite" className="text-xs text-center text-muted-foreground">{msg}</p>}
      {loadError && !loading ? (
        <div className="settings-inline-state"><p>Broadcast lists could not be loaded.</p><button type="button" onClick={load}>Try again</button></div>
      ) : loading ? (
        <p className="text-xs text-muted-foreground text-center py-3">Loading…</p>
      ) : lists.length === 0 && !showCreate ? (
        <p className="text-xs text-muted-foreground text-center py-2">
          No lists yet — message many people at once, each gets a private 1-1 chat.
        </p>
      ) : (
        lists.map((l) => (
          <div key={l.id} className="rounded-xl border border-subtle p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold truncate flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                {l.name}
              </p>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[11px] text-muted-foreground">{l.member_count ?? 0} people</span>
                <button onClick={() => setDeleteId(l.id)} className="touch-44 p-1.5 rounded-full hover:bg-muted text-muted-foreground hover:text-destructive" aria-label="Delete list">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {showSend && (
              <div className="flex gap-2">
                <input
                  value={drafts[l.id] || ''}
                  onChange={(e) => setDrafts((d) => ({ ...d, [l.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      requestSend(l)
                    }
                  }}
                  placeholder={`Broadcast to ${l.name}…`}
                  aria-label={`Broadcast message to ${l.name}`}
                  maxLength={4000}
                  className="flex-1 min-w-0 min-h-[44px] px-3 py-2 rounded-xl border outline-none text-base"
                  style={fieldStyle}
                />
                <button
                  onClick={() => requestSend(l)}
                  disabled={sendingId === l.id || !(drafts[l.id] || '').trim()}
                  className="min-w-[44px] min-h-[44px] px-3 rounded-xl btn-primary disabled:opacity-40 shrink-0"
                  aria-label="Send broadcast"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        ))
      )}
      {sendConfirm && (
        <ConfirmDialog
          title={`Send broadcast to “${sendConfirm.name}”?`}
          body={sendConfirm.count != null
            ? `This message will be sent to ${sendConfirm.count} ${sendConfirm.count === 1 ? 'person' : 'people'} in “${sendConfirm.name}”, each as a private 1-1 chat. It cannot be unsent.`
            : `This message will be sent to everyone in “${sendConfirm.name}”, each as a private 1-1 chat. It cannot be unsent.`}
          confirmLabel="Send broadcast"
          tone="primary"
          busy={sendingId === sendConfirm.id}
          onCancel={() => { if (sendingId !== sendConfirm.id) setSendConfirm(null) }}
          onConfirm={async () => { await send(sendConfirm.id); setSendConfirm(null) }}
        />
      )}
      {deleteId !== null && (
        <ConfirmDialog
          title="Delete this broadcast list?"
          body="The list will be deleted. Chats already sent stay in your chat list."
          confirmLabel="Delete list"
          onCancel={() => setDeleteId(null)}
          onConfirm={() => remove(deleteId)}
        />
      )}
    </div>
  )
}

/* ── Communities quick list (real data + open) ──────────────────── */
function CommunitiesQuickList({ onOpen }: { onOpen: (convId: number) => void }) {
  const [lists, setLists] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)

  const load = () => {
    setLoading(true)
    setError(false)
    communityApi
      .list()
      .then((r: any) => {
        if (r?.success) setLists(r.data || [])
        else setError(true)
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  if (loading) return <p className="text-xs text-muted-foreground text-center py-2" role="status">Loading communities…</p>
  if (error) return <div className="settings-inline-state"><p>Communities could not be loaded.</p><button type="button" onClick={load}>Try again</button></div>
  if (lists.length === 0)
    return (
      <p className="text-xs text-muted-foreground">
        No communities yet — gather related groups under one roof from Chats → ⋮ → Communities.
      </p>
    )
  return (
    <div className="space-y-1">
      {lists.map((c) => (
        <div key={c.id} className="py-1.5 border-b border-[var(--k-border)]/40 last:border-0">
          <p className="text-sm font-semibold truncate">{c.name}</p>
          {(c.groups || []).length === 0 ? (
            <p className="text-xs text-muted-foreground">No groups linked yet.</p>
          ) : (
            (c.groups || []).slice(0, 4).map((g: any) => (
              <button
                key={g.id}
                onClick={() => onOpen(g.id)}
                className="w-full text-left text-xs text-muted-foreground hover:text-secondary truncate py-0.5"
              >
                {g.title || 'Group'} · {g.member_count ?? 0} members →
              </button>
            ))
          )}
        </div>
      ))}
    </div>
  )
}

/* ── Invite section (real share + real contacts) ────────────────── */
function InviteSection() {
  const [contacts, setContacts] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const load = () => {
    setLoading(true)
    setLoadError(false)
    extendedApi
      .contacts()
      .then((r: any) => {
        if (r?.success) setContacts(r.data || [])
        else setLoadError(true)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const link = `${window.location.origin}/signup`

  const shareLink = async () => {
    const text = `Join me on Kronizen: ${link}`
    try {
      if (navigator.share) await navigator.share({ title: 'Kronizen', text })
      else {
        await navigator.clipboard.writeText(text)
        setMsg('Invite link copied')
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setMsg('Invite link could not be shared or copied in this browser')
    }
  }

  const invitePerson = async (u: any) => {
    const text = `Join me on Kronizen, ${u.display_name || u.username}: ${link}`
    try {
      if (navigator.share) await navigator.share({ title: 'Kronizen invite', text })
      else {
        await navigator.clipboard.writeText(text)
        setMsg(`Invite for ${u.display_name || u.username} copied`)
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setMsg('Invite could not be shared or copied in this browser')
    }
  }

  return (
    <div className="space-y-3">
      <button onClick={shareLink} className="w-full py-2.5 rounded-xl btn-primary text-sm font-medium">
        Share link
      </button>
      {msg && <p className="text-xs text-center text-muted-foreground">{msg}</p>}
      <div>
        <SectionLabel>From contacts</SectionLabel>
        {loading ? (
          <p className="text-xs text-muted-foreground py-2" role="status">Loading…</p>
        ) : loadError ? (
          <div className="settings-inline-state"><p>Contacts could not be loaded.</p><button type="button" onClick={load}>Try again</button></div>
        ) : contacts.length === 0 ? (
          <p className="text-xs text-muted-foreground py-1">No contacts yet — add people from Chats → Contacts.</p>
        ) : (
          contacts.slice(0, 20).map((u: any) => (
            <div key={u.id} className="flex items-center gap-2.5 py-1.5 border-b border-[var(--k-border)]/40 last:border-0">
              <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-sm font-bold shrink-0 overflow-hidden">
                {u.avatar_url ? (
                  <img src={u.avatar_url} alt="" className="w-full h-full object-cover" loading="lazy" />
                ) : (
                  (u.display_name || u.username || '?')[0].toUpperCase()
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate">{u.display_name}</p>
                <p className="text-xs text-muted-foreground truncate">@{u.username}</p>
              </div>
              <button
                onClick={() => invitePerson(u)}
                className="text-xs font-semibold text-[var(--success)] shrink-0 px-2 py-1"
              >
                INVITE
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/* ── Full account backup & restore (real API) ─────────────────── */
function BackupManager() {
  const [busy, setBusy] = useState<'idle' | 'export' | 'restore'>('idle')
  const [msg, setMsg] = useState<string | null>(null)
  const [pendingRestore, setPendingRestore] = useState<{ parsed: any; name: string } | null>(null)

  const doExport = async () => {
    setBusy('export'); setMsg(null)
    try {
      const r: any = await backupApi.export()
      if (!r?.success) { setMsg(r?.message || 'Export failed'); return }
      const stamp = new Date().toISOString().slice(0, 10)
      const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = `kronizen-backup-${stamp}.json`; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 4000)
      const c = r.data?.counts
      setMsg(c ? `Downloaded ${c.conversations} chats, ${c.messages} messages` : 'Backup downloaded')
    } catch (e: any) {
      setMsg(e.response?.data?.detail || e.response?.data?.message || 'Export failed')
    } finally { setBusy('idle') }
  }

  const pickRestore = async (f: File | undefined) => {
    if (!f) return
    setMsg(null)
    try {
      const parsed = JSON.parse(await f.text())
      // Confirm first (Cancel focused): restore merges into the live
      // account, it is not a preview.
      setPendingRestore({ parsed, name: f.name })
    } catch {
      setMsg('That file is not a Kronizen backup (invalid JSON)')
    }
  }

  const doRestore = async () => {
    if (!pendingRestore) return
    const { parsed } = pendingRestore
    setPendingRestore(null)
    setBusy('restore'); setMsg(null)
    try {
      const r: any = await backupApi.restore(parsed)
      if (r?.success) {
        setMsg(r.message || 'Restore complete')
        try { await useChatStore.getState().fetchConversations() } catch {}
      } else setMsg(r?.message || 'Restore failed')
    } catch (e: any) {
      setMsg(e.response?.data?.detail || e.response?.data?.message || 'Invalid backup file')
    } finally { setBusy('idle') }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button onClick={doExport} disabled={busy !== 'idle'}
          className="flex-1 py-2 rounded-xl btn-primary text-sm font-medium disabled:opacity-50">
          {busy === 'export' ? 'Exporting…' : 'Download backup'}
        </button>
        <label className={`flex-1 min-h-[44px] flex items-center justify-center py-2 rounded-xl bg-background border border-[var(--k-border)] text-sm text-center cursor-pointer hover:bg-muted transition-colors ${busy !== 'idle' ? 'opacity-50 pointer-events-none' : ''}`}>
          {busy === 'restore' ? 'Restoring…' : 'Restore file'}
          <input type="file" accept="application/json,.json" className="hidden"
            onChange={(e) => { pickRestore(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      {msg && <p className="text-xs text-center text-muted-foreground">{msg}</p>}
      <p className="text-xs text-muted-foreground">One JSON file: profile + settings + all your chats. Files stay as links — blobs aren&apos;t embedded. Restore merges, never deletes.</p>
      {pendingRestore && (
        <ConfirmDialog
          title="Restore this backup?"
          body={`“${pendingRestore.name}” will be merged into your account — profile, settings and chats from the file are applied. Nothing is deleted, and this cannot be undone as one step.`}
          confirmLabel="Restore backup"
          tone="primary"
          onCancel={() => setPendingRestore(null)}
          onConfirm={doRestore}
        />
      )}
    </div>
  )
}

/* ── Locked chats (real, via lock store) ────────────────────────── */
function LockedChats() {
  const lockedIds = useLockStore((s) => s.lockedIds)
  const unlockChat = useLockStore((s) => s.unlockChat)
  const conversations = useChatStore((s: any) => s.conversations)
  const [confirmId, setConfirmId] = useState<number | null>(null)
  // Phase 49: lockedIds is number[] — Object.keys() listed array
  // indices ("Chat 0") and unlocked the wrong chat.
  const ids = lockedIds || []
  if (ids.length === 0)
    return (
      <p className="text-xs text-muted-foreground">
        No locked chats. Lock a chat from its header menu — it will ask for your app PIN to open.
      </p>
    )
  const byId = new Map<string, any>((conversations || []).map((c: any) => [String(c.id), c]))
  return (
    <div className="space-y-1">
      {ids.map((id) => {
        const c = byId.get(String(id))
        return (
          <div key={id} className="flex items-center gap-2 py-1.5 border-b border-[var(--k-border)]/40 last:border-0">
            <Lock className="w-3.5 h-3.5 text-tertiary shrink-0" />
            <p className="flex-1 min-w-0 text-sm truncate">{c?.title || `Chat ${id}`}</p>
            <button
              onClick={() => setConfirmId(Number(id))}
              className="text-xs px-2.5 py-1 rounded-lg bg-background border border-[var(--k-border)] hover:bg-muted transition-colors shrink-0"
            >
              Unlock
            </button>
          </div>
        )
      })}
      {confirmId !== null && (
        <ConfirmDialog
          title="Remove chat lock?"
          body={`“${byId.get(String(confirmId))?.title || `Chat ${confirmId}`}” will open without your app PIN from now on. You can lock it again from its header menu.`}
          confirmLabel="Remove lock"
          onCancel={() => setConfirmId(null)}
          onConfirm={() => { unlockChat(confirmId); setConfirmId(null) }}
        />
      )}
    </div>
  )
}

/* ── Static info row (WhatsApp sub-page style, honest when N/A) ──── */
function InfoRow({ title, sub, value }: { title: string; sub?: string; value?: string }) {
  return (
    <div className="py-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[15px] font-medium">{title}</p>
        {value && (
          <span className="text-xs text-muted-foreground uppercase tracking-wide shrink-0">{value}</span>
        )}
      </div>
      {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  )
}

/* ── Contacts quick list (real data + start chat) ───────────────── */
function ContactsQuickList({ onOpen }: { onOpen: (convId: number) => void }) {
  const [contacts, setContacts] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = () => {
    setLoading(true)
    setLoadError(false)
    extendedApi
      .contacts()
      .then((r: any) => {
        if (r?.success) setContacts(r.data || [])
        else setLoadError(true)
      })
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const chat = async (u: any) => {
    if (busyId) return
    setBusyId(u.id)
    try {
      const r: any = await convApi.create({ participant_id: u.id })
      if (r?.success) onOpen(r.data.id)
      else setMsg(r?.message || 'Failed to start chat')
    } catch (e: any) {
      setMsg(e.response?.data?.detail || e.response?.data?.message || 'Failed to start chat')
    } finally {
      setBusyId(null)
    }
  }

  if (loading) return <p className="text-xs text-muted-foreground text-center py-2" role="status">Loading…</p>
  if (loadError)
    return <div className="settings-inline-state"><p>Contacts could not be loaded.</p><button type="button" onClick={load}>Try again</button></div>
  if (contacts.length === 0)
    return (
      <p className="text-xs text-muted-foreground">
        No contacts yet — find people by username from the chat search to start talking.
      </p>
    )
  return (
    <div className="space-y-1">
      {msg && <p className="text-xs text-center text-muted-foreground">{msg}</p>}
      {contacts.slice(0, 15).map((u: any) => (
        <div key={u.id} className="flex items-center gap-2.5 py-1.5 border-b border-[var(--k-border)]/40 last:border-0">
          <div className="w-9 h-9 rounded-full bg-muted flex items-center justify-center text-sm font-bold shrink-0 overflow-hidden">
            {u.avatar_url ? (
              <img src={u.avatar_url} alt="" className="w-full h-full object-cover" loading="lazy" />
            ) : (
              (u.display_name || u.username || '?')[0].toUpperCase()
            )}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate">{u.display_name}</p>
            <p className="text-xs text-muted-foreground truncate">@{u.username}</p>
          </div>
          <button
            onClick={() => chat(u)}
            disabled={busyId === u.id}
            className="px-3 py-1.5 rounded-full btn-primary text-[13px] font-semibold shrink-0 disabled:opacity-50"
          >
            {busyId === u.id ? '…' : 'Chat'}
          </button>
        </div>
      ))}
      {contacts.length > 15 && (
        <p className="text-xs text-muted-foreground text-center pt-1">+ {contacts.length - 15} more in the full list</p>
      )}
    </div>
  )
}

/* ── Main shared settings UI ────────────────────────────────────── */
export function WhatsAppSettings({
  layout,
  onBack,
  onLogout,
  onOpenConversation,
}: {
  layout: 'page' | 'panel'
  onBack: () => void
  onLogout: () => void
  onOpenConversation: (convId: number) => void
}) {
  const { user, logout } = useAuthStore() as any
  const t = useChrome()
  const chatWallpaper = useSettingsStore((s) => s.chat_wallpaper)
  const setCurrent = useChatStore((s: any) => s.setCurrent)
  const fetchMessages = useChatStore((s: any) => s.fetchMessages)
  const [currentPwd, setCurrentPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [pwdMsg, setPwdMsg] = useState<string | null>(null)
  const [changingPassword, setChangingPassword] = useState(false)
  const [sessions, setSessions] = useState<any[]>([])
  const [showPrivacy, setShowPrivacy] = useState(false)
  const [storage, setStorage] = useState<any>(null)
  const [blocked, setBlocked] = useState<any[] | null>(null)
  const [buildInfo, setBuildInfo] = useState<{ service?: string; version?: string; commit?: string }>({})
  const [buildInfoState, setBuildInfoState] = useState<'loading'|'ready'|'error'>('loading')
  const [openRow, setOpenRow] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  // Phase 50.1: Settings home is a category LIST only; every category
  // (and Account Center) is its own page. null = home.
  const [activePage, setActivePage] = useState<string | null>(null)
  const lastPageRef = useRef<string | null>(null)
  const settingsScrollRef = useRef<HTMLDivElement>(null)
  const pageHeadingRef = useRef<HTMLHeadingElement>(null)
  const [editing, setEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const [editAbout, setEditAbout] = useState('')
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileMsg, setProfileMsg] = useState<string | null>(null)
  const [showQr, setShowQr] = useState(false)
  const qrDialogRef = useRef<HTMLDivElement>(null)
  const shareBtnRef = useRef<HTMLButtonElement>(null)
  // Phase 13.1: every share-dialog close path (Escape via the topmost-only
  // capture hook, X, scrim) stays in Settings and returns focus to the
  // exact share opener with a visible ring.
  const closeShare = () => {
    setShowQr(false)
    requestAnimationFrame(() => {
      shareBtnRef.current?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    })
  }
  useEscapeKey(closeShare, showQr)
  useFocusTrap(qrDialogRef, showQr)
  // Phase 17 account deletion (Account Center). ConfirmDialog has no
  // field support, so this is a ConfirmDialog-style alertdialog with
  // the same scrim/card/actions, Cancel focused first.
  const [showDeleteAccount, setShowDeleteAccount] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteConfirmation, setDeleteConfirmation] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deleteDialogRef = useRef<HTMLDivElement>(null)
  const deleteBtnRef = useRef<HTMLButtonElement>(null)
  const closeDeleteAccount = () => {
    if (deleteBusy) return
    setShowDeleteAccount(false)
    setDeletePassword('')
    setDeleteConfirmation('')
    setDeleteError(null)
    requestAnimationFrame(() => {
      deleteBtnRef.current?.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
    })
  }
  useEscapeKey(closeDeleteAccount, showDeleteAccount)
  useFocusTrap(deleteDialogRef, showDeleteAccount)
  // Local accounts confirm with their password; Google/Firebase
  // accounts have none, so they confirm by typing their username.
  // When the provider is unknown we show the password field but do
  // not require it — the server checks whichever applies.
  const authProvider = String((user as any)?.auth_provider || (user as any)?.provider || '').toLowerCase()
  const hasPasswordFlag = (user as any)?.has_password
  const showDeletePassword = hasPasswordFlag !== false && !['google', 'firebase', 'oauth', 'apple'].includes(authProvider)
  const deletePasswordRequired = hasPasswordFlag === true || ['local', 'password', 'email'].includes(authProvider)
  const canDeleteAccount =
    !deleteBusy &&
    !!user?.username &&
    deleteConfirmation === user.username &&
    (!deletePasswordRequired || deletePassword.length > 0)
  const [notice, setNotice] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'logout'|'logout-others'|'clear-local'|'clear-cache'|null>(null)
  const [sessionConfirm, setSessionConfirm] = useState<any | null>(null)
  const [cacheMsg, setCacheMsg] = useState<string | null>(null)
  const [sessionsState, setSessionsState] = useState<'loading'|'ready'|'error'>('loading')
  const [storageState, setStorageState] = useState<'loading'|'ready'|'error'>('loading')
  const [blockedState, setBlockedState] = useState<'loading'|'ready'|'error'>('loading')
  const [actionMsg, setActionMsg] = useState<string | null>(null)
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null)

  // Result notices are transient: clear them instead of leaving a
  // stale "logged out" banner for the whole Settings visit.
  useEffect(() => {
    if (!notice && !actionMsg) return
    const t = setTimeout(() => { setNotice(null); setActionMsg(null) }, 6000)
    return () => clearTimeout(t)
  }, [notice, actionMsg])

  const loadSessions = () => { setSessionsState('loading'); sessionsApi.list().then(r=>{ if(r.success) { setSessions(r.data); setSessionsState('ready') } else setSessionsState('error') }).catch(()=> setSessionsState('error')) }
  const loadStorage = () => { setStorageState('loading'); storageApi.dashboard().then(r=>{ if(r.success) { setStorage(r.data); setStorageState('ready') } else setStorageState('error') }).catch(()=> setStorageState('error')) }
  const loadBlocked = () => { setBlockedState('loading'); blockApi.list().then((r:any)=>{ if (r?.success) { setBlocked(r.data || []); setBlockedState('ready') } else setBlockedState('error') }).catch(()=> setBlockedState('error')) }
  useEffect(()=>{ loadSessions(); loadStorage(); loadBlocked() }, [])
  const loadBuildInfo = () => {
    setBuildInfoState('loading')
    fetch('/api/health')
      .then((r) => r.json())
      .then((j) => {
        if (j?.data?.version || j?.data?.commit) {
          setBuildInfo({ service: j.data.service, version: j.data.version, commit: j.data.commit })
          setBuildInfoState('ready')
        } else setBuildInfoState('error')
      })
      .catch(() => setBuildInfoState('error'))
  }
  useEffect(loadBuildInfo, [])

  const handleChangePwd = async ()=>{
    setPwdMsg(null)
    if (newPwd.length < 6) { setPwdMsg('New password needs at least 6 characters'); return }
    setChangingPassword(true)
    try {
      const res = await extendedApi.changePassword(currentPwd, newPwd)
      if (res.success) { setPwdMsg('Password updated'); setCurrentPwd(''); setNewPwd('') }
      else setPwdMsg(res.message || 'Password could not be updated')
    } catch (e:any) { setPwdMsg(e.response?.data?.detail || e.response?.data?.message || 'Failed') }
    finally { setChangingPassword(false) }
  }

  const handleLogout = async ()=>{
    await logout()
    onLogout()
  }

  const handleDeleteSession = async (id: string | number)=>{
    try {
      const r: any = await sessionsApi.remove(id)
      if (r && r.success === false) { setActionMsg(r.message || 'That session could not be logged out'); return }
      setSessions(s=> s.filter((x:any)=> String(x.id) !== String(id)))
      setActionMsg('Session logged out')
    } catch (e:any) { setActionMsg(e.response?.data?.detail || e.response?.data?.message || 'That session could not be logged out') }
  }
  const handleLogoutOthers = async () => {
    try {
      const r: any = await sessionsApi.logoutOthers()
      // Close either way: the result message lives behind the dialog.
      setConfirm(null)
      if (r && r.success === false) { setActionMsg(r.message || 'Other sessions could not be logged out'); return }
      setSessions(sessions.filter(s => s.is_current))
      setActionMsg('Other sessions logged out')
    } catch (e:any) {
      setConfirm(null)
      setActionMsg(e.response?.data?.detail || e.response?.data?.message || 'Other sessions could not be logged out')
    }
  }

  const handleDeleteAccount = async () => {
    if (!canDeleteAccount) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      const r: any = await usersApi.deleteMe({
        password: showDeletePassword ? deletePassword || null : null,
        confirmation: deleteConfirmation,
      })
      if (r && r.success === false) {
        setDeleteError(r.message || 'Your account could not be deleted. Check your password and try again.')
        return
      }
      setShowDeleteAccount(false)
      setDeletePassword('')
      setDeleteConfirmation('')
      await logout()
      onLogout()
    } catch (e: any) {
      setDeleteError(e.response?.data?.detail || e.response?.data?.message || 'Your account could not be deleted. Check your connection and try again.')
    } finally {
      setDeleteBusy(false)
    }
  }

  const handleUnblock = async (userId: number)=>{
    try {
      const r: any = await blockApi.unblock(userId)
      if (r && r.success === false) { setActionMsg(r.message || 'That person could not be unblocked'); return }
      setBlocked(b=> (b || []).filter((x:any)=> x.user_id !== userId))
      setActionMsg('Person unblocked')
    } catch (e:any) { setActionMsg(e.response?.data?.detail || e.response?.data?.message || 'That person could not be unblocked') }
  }

  const startEdit = () => {
    setEditName(user?.display_name || '')
    setEditAbout(displayAbout(user?.about))
    setProfileMsg(null)
    setEditing(true)
  }

  const saveProfile = async () => {
    const { setUser } = useAuthStore.getState() as any
    if (!editName.trim()) { setProfileMsg('Name is required'); return }
    setSavingProfile(true)
    try {
      const r = await usersApi.updateMe({ display_name: editName.trim(), about: editAbout.trim() })
      if (r?.success && r.data) {
        setUser(r.data)
        setEditing(false)
        setNotice('Profile updated')
        setProfileMsg(null)
      } else {
        setProfileMsg(r?.message || 'Profile could not be saved')
      }
    } catch (e: any) {
      setProfileMsg(e.response?.data?.detail || e.response?.data?.message || 'Could not save')
    } finally {
      setSavingProfile(false)
    }
  }

  const copyHandle = async () => {
    try {
      await navigator.clipboard.writeText(`@${user?.username || ''}`)
      setNotice('Handle copied')
    } catch { setNotice('Handle could not be copied in this browser') }
  }

  const openConversation = async (id: number) => {
    try {
      setCurrent(id)
      await fetchMessages(id)
    } catch {}
    onOpenConversation(id)
  }

  const copyFeedbackInfo = async () => {
    const info = `Kronizen feedback\nService: ${buildInfo.service || '?'}\nVersion: ${buildInfo.version || '?'}\nBuild: ${buildInfo.commit || '?'}\nAccount: @${user?.username || '?'}\n\nDescribe the issue:\n`
    try {
      await navigator.clipboard.writeText(info)
      setFeedbackMsg('Template copied — paste it anywhere to reach us')
    } catch {
      setFeedbackMsg('Copy failed in this browser')
    }
  }

  type Row = {
    id: string
    icon: any
    title: string
    subtitle?: string
    body?: React.ReactNode
  }
  const ROW_GROUP: Record<string, string> = {
    linked: 'Account', account: 'Account', accounts: 'Account', moderation: 'Account',
    privacy: 'Privacy and safety', parental: 'Privacy and safety',
    notifications: 'Notifications',
    appearance: 'Appearance and accessibility', accessibility: 'Appearance and accessibility', language: 'Appearance and accessibility',
    chats: 'Chats and media', lists: 'Chats and media', broadcasts: 'Chats and media', invite: 'Chats and media',
    storage: 'Storage and data',
    help: 'Help and about', updates: 'Help and about', install: 'Help and about',
  }
  const GROUP_ORDER = ['Account', 'Privacy and safety', 'Notifications', 'Appearance and accessibility', 'Chats and media', 'Storage and data', 'Help and about']
  const ROW_KEYWORDS: Record<string, string> = {
    linked: 'devices sessions login browser qr pairing log out logout',
    account: 'password passkey security email username two step pin logout log out sign out remove',
    privacy: 'blocked disappearing timer delete messages online last seen read receipts groups callers location app lock chat lock link previews typing profile photo about status audience close friends',
    lists: 'contacts people groups communities broadcast delete',
    chats: 'enter send font typing backup export download my data archive transcript stickers media delete',
    appearance: 'theme light dark system accent colour color wallpaper ai model font bubble icon',
    broadcasts: 'broadcast list send many delete remove',
    notifications: 'alerts sound tone vibration desktop previews preview privacy lock screen do not disturb permission quiet hours schedule groups channels communities status calls mentions category',
    storage: 'data network download upload quality photo compress smaller original clear local cache size delete erase wipe data saver by chat export',
    parental: 'family safety children app lock',
    accessibility: 'contrast high contrast text size spacing animation large reduce motion transparency gestures haptics vibration motion intensity calm expressive shortcuts keyboard tutorial guide pinch swipe',
    language: 'language english hindi navigation nav menu labels translate translation',
    help: 'feedback support contact terms policy version debug bug report',
    invite: 'invite friend share link contacts',
    moderation: 'admin reports safety',
    updates: 'version build update reload',
    install: 'install pwa home screen offline app',
    accounts: 'profile photo avatar picture name about email verified sessions logout log out sign out delete account account deletion remove account account centre center',
  }

  /* Phase 50: group subtitles + a coloured tile tone per row, and a
     jump helper for cross-links/chips that clears any search filter
     first so the target row is actually on screen. */
  const GROUP_SUB: Record<string, string> = {
    'Account': 'Devices, security and your profile',
    'Privacy and safety': 'Who can see you, locks and blocked people',
    'Notifications': 'Tones, quiet hours and what alerts you',
    'Appearance and accessibility': 'Theme, wallpaper, text and motion',
    'Chats and media': 'Lists, broadcasts and chat behaviour',
    'Storage and data': 'Space used, downloads and cache',
    'Help and about': 'Feedback, updates and install',
  }
  const ROW_TONE: Record<string, string> = {
    linked: 'blue', account: 'violet', accounts: 'indigo', moderation: 'rose',
    privacy: 'green', parental: 'teal', notifications: 'amber',
    appearance: 'pink', accessibility: 'cyan', language: 'blue',
    chats: 'violet', lists: 'teal', broadcasts: 'amber', invite: 'green',
    storage: 'slate', help: 'cyan', updates: 'indigo', install: 'blue',
  }
  const pageForRow = (id: string) =>
    id === 'accounts' ? 'Account Center' : ROW_GROUP[id] || 'Help and about'
  const pageSlug = (page: string) => page.toLowerCase().replace(/[^a-z]+/g, '-')
  const scrollSettingsTop = () => {
    try { settingsScrollRef.current?.scrollTo({ top: 0 }) } catch { /* older webview */ }
    if (layout === 'page') { try { window.scrollTo({ top: 0 }) } catch { /* noop */ } }
  }
  const openPage = (page: string) => {
    lastPageRef.current = page
    setActivePage(page)
    setOpenRow(page === 'Account Center' ? 'accounts' : null)
    requestAnimationFrame(() => {
      scrollSettingsTop()
      pageHeadingRef.current?.focus({ preventScroll: true })
    })
  }
  const goSettingsHome = () => {
    const page = lastPageRef.current
    setActivePage(null)
    setOpenRow(null)
    requestAnimationFrame(() => {
      scrollSettingsTop()
      if (page) {
        document.getElementById(`settings-category-${pageSlug(page)}`)
          ?.focus({ preventScroll: true })
      }
    })
  }
  // Escape on a category page returns to the Settings list (dialogs
  // opened inside the page register later on the escape stack, so
  // they still close first). Home keeps the panel's own Escape.
  useEscapeKey(goSettingsHome, activePage !== null)
  const jumpToRow = (id: string) => {
    setQuery('')
    const page = pageForRow(id)
    lastPageRef.current = page
    setActivePage(page)
    setOpenRow(id)
    // Search/chips jump to the row's PAGE with the row open, then
    // scroll + focus it (double rAF: page must render first).
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById(`settings-row-${id}`)
      el?.scrollIntoView({
        block: 'start',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      })
      el?.focus({ preventScroll: true })
    }))
  }

  const rows: Row[] = [
    {
      id: 'linked',
      icon: MonitorSmartphone,
      title: 'Linked devices',
      subtitle: 'Use Kronizen on other devices',
      body: (
        <div className="space-y-2">
          <SectionLabel>Device status</SectionLabel>
          {sessionsState === 'loading' && <p role="status" className="text-xs text-muted-foreground">Loading sessions…</p>}
          {sessionsState === 'error' && (
            <div className="settings-inline-state">
              <p>Sessions could not be loaded.</p>
              <button type="button" onClick={loadSessions}>Try again</button>
            </div>
          )}
          {sessionsState === 'ready' && sessions.length === 0 && <p className="text-xs text-muted-foreground">No sessions found.</p>}
          {sessions.map((s: any) => (
            <div key={s.id} className="flex justify-between items-center gap-2 py-1.5 border-b border-[var(--k-border)]/40 last:border-0">
              <div className="min-w-0">
                <p className="text-xs font-medium truncate">{s.device_info || s.device || 'Unknown device'}</p>
                <p className="text-xs text-muted-foreground truncate">{s.browser_info || s.browser || s.user_agent || ''}</p>
              </div>
              {s.is_current
                ? <span className="text-xs text-muted-foreground shrink-0">✓ Current</span>
                : <button onClick={() => setSessionConfirm(s)} className="text-xs min-h-[44px] px-3 py-0.5 rounded-lg bg-background border border-[var(--k-border)] hover:text-destructive hover:border-destructive/40 transition-colors shrink-0">Log out</button>}
            </div>
          ))}
          {sessions.length > 1 && (
            <button onClick={() => setConfirm('logout-others')} className="mt-1 w-full min-h-[44px] py-1.5 rounded-lg bg-background border border-[var(--k-border)] text-xs hover:bg-muted transition-colors">
              Log out other sessions
            </button>
          )}
          <p className="text-xs text-muted-foreground flex items-start gap-1.5 pt-1">
            <Info className="w-3.5 h-3.5 shrink-0 mt-px" />
            QR code pairing isn&apos;t available yet — every signed-in browser or app shows up here.
          </p>
        </div>
      ),
    },
    {
      id: 'account',
      icon: KeyRound,
      title: 'Account',
      subtitle: 'Security notifications, change password',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Add account</SectionLabel>
            <p className="text-xs text-muted-foreground mt-1">One account per device — log out below to switch accounts.</p>
          </div>
          <div>
            <SectionLabel>Login and security</SectionLabel>
            <div className="mt-1 divide-y divide-[var(--k-border)]/40">
              <InfoRow title="Passkeys" sub="Sign in with fingerprint, face or device PIN." />
              <div className="py-1">
                <PasskeySettings />
              </div>
              <div className="py-1">
                <div className="flex justify-between text-xs gap-2 py-1">
                  <span className="text-muted-foreground shrink-0">Password</span>
                  <span className="font-medium">••••••••</span>
                </div>
                <input type="password" value={currentPwd} onChange={e => setCurrentPwd(e.target.value)} placeholder="Current password" aria-label="Current password" autoComplete="current-password" className="auth-input w-full min-h-[44px] px-3 py-2 rounded-lg text-base mt-1" />
                <input type="password" value={newPwd} onChange={e => setNewPwd(e.target.value)} placeholder="New password (min 6)" aria-label="New password" autoComplete="new-password" className="auth-input w-full min-h-[44px] px-3 py-2 rounded-lg text-base mt-1.5" />
                <button onClick={handleChangePwd} className="auth-submit-btn w-full min-h-[44px] py-2 rounded-lg text-white text-sm font-medium mt-1.5" disabled={changingPassword || !currentPwd || newPwd.length < 6}>
                  {changingPassword ? 'Updating...' : 'Update password'}
                </button>
                {pwdMsg && <p role="status" aria-live="polite" className="text-xs text-center p-1.5 rounded-lg bg-background mt-1.5">{pwdMsg}</p>}
                {newPwd.length > 0 && newPwd.length < 6 && <p className="text-xs text-muted-foreground mt-1">New password needs at least 6 characters.</p>}
                <div className="flex justify-between text-xs gap-2 py-1">
                  <span className="text-muted-foreground shrink-0">Email</span>
                  <span className="font-medium truncate ml-2">{user?.email || '—'}{(user as any)?.email_verified ? ' · verified' : ''}</span>
                </div>
              </div>
              <div className="py-1">
                <SectionLabel>Two-step verification</SectionLabel>
                <p className="text-xs text-muted-foreground mt-1">Your app PIN is Kronizen&apos;s second factor — it gates the app and locked chats. It lives in one place, under Privacy → App lock.</p>
                <button
                  onClick={() => jumpToRow('privacy')}
                  className="mt-2 w-full min-h-[44px] py-2 rounded-xl bg-background border border-[var(--k-border)] text-sm font-medium hover:bg-muted transition-colors"
                >
                  Open Privacy → App lock
                </button>
              </div>
              <div className="py-1">
                <SectionLabel>Security notifications</SectionLabel>
                <SecurityAlerts />
              </div>
            </div>
          </div>
          <div>
            <SectionLabel>Your account</SectionLabel>
            <div className="mt-1 divide-y divide-[var(--k-border)]/40">
              <div className="flex justify-between py-2 gap-2">
                <div>
                  <p className="text-[15px] font-medium">Username</p>
                  <p className="text-xs text-muted-foreground mt-0.5">@{user?.username}</p>
                </div>
              </div>
              <InfoRow title="Change phone number" sub="Kronizen identities are usernames, not phone numbers — there's no number to change." />
              <InfoRow title="Ad preferences in Account Center" sub="Kronizen shows no ads — there's nothing to prefer." />
            </div>
          </div>
          <button type="button" onClick={() => setConfirm('logout')} className="w-full min-h-[44px] flex items-center justify-center gap-2 py-2.5 rounded-xl font-medium text-[var(--error)] hover:bg-destructive/10 transition-colors text-sm">
            <LogOut className="w-4 h-4" /> Log out
          </button>
        </div>
      ),
    },
    {
      id: 'privacy',
      icon: Lock,
      title: 'Privacy',
      subtitle: 'Blocked accounts, disappearing messages',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Who can see my personal info</SectionLabel>
            <div className="mt-1">
              <PrivacyQuickSettings />
            </div>
          </div>
          <div>
            <SectionLabel>Disappearing messages</SectionLabel>
            <div className="mt-1">
              <DefaultTimerRow />
            </div>
          </div>
          <div className="divide-y divide-[var(--k-border)]/40">
            <SelectRow
              k="group_add_privacy"
              label="Who can add you to groups"
              desc="Nobody = invite links only; Contacts = people you chat with"
              options={[
                { id: 'everyone', label: 'Everyone' },
                { id: 'contacts', label: 'My contacts' },
                { id: 'nobody', label: 'Nobody' },
              ]}
            />
            <InfoRow title="Live location" sub="Share real-time location from any chat (＋ → navigate icon → duration)." />
            <ToggleRow k="silence_unknown_callers" label="Silence unknown callers" desc="Calls from strangers auto-decline; they appear in call history" />
          </div>
          <div>
            <SectionLabel>Contacts</SectionLabel>
            <div className="mt-1">
              {blockedState === 'loading' ? (
                <p role="status" className="text-xs text-muted-foreground">Loading blocked accounts…</p>
              ) : blockedState === 'error' ? (
                <div className="settings-inline-state"><p>Blocked accounts could not be loaded.</p><button type="button" onClick={loadBlocked}>Try again</button></div>
              ) : !blocked || blocked.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nobody blocked.</p>
              ) : blocked.map((b: any) => (
                <div key={b.user_id} className="flex items-center gap-2.5 py-1.5 border-b border-[var(--k-border)]/40 last:border-0">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{b.display_name || b.username}</p>
                    <p className="text-xs text-muted-foreground truncate">@{b.username}</p>
                  </div>
                  <button onClick={() => handleUnblock(b.user_id)} className="text-xs min-h-[44px] px-3 py-1 rounded-lg bg-background border border-[var(--k-border)] hover:bg-muted transition-colors shrink-0">Unblock</button>
                </div>
              ))}
            </div>
          </div>
          <div>
            <SectionLabel>App lock</SectionLabel>
            <div className="mt-1">
              <AppLockSettings />
            </div>
          </div>
          <div>
            <SectionLabel>Chat lock</SectionLabel>
            <div className="mt-1">
              <LockedChats />
            </div>
          </div>
          <div>
            <SectionLabel>Advanced</SectionLabel>
            <div className="mt-1 space-y-2">
              <ToggleRow k="link_previews" label="Link previews" desc="Unfurl links into rich cards" />
              <InfoRow title="Allow camera effects" sub="Camera effects aren't available yet." />
            </div>
          </div>
          {showPrivacy ? (
            <div>
              <div className="flex justify-end mb-1">
                <button onClick={()=>setShowPrivacy(false)} className="text-xs min-h-[44px] px-3 py-1 rounded-lg bg-background border border-[var(--k-border)] hover:bg-muted transition-colors">Close</button>
              </div>
              <PrivacyCenter />
            </div>
          ) : (
            <button onClick={()=>setShowPrivacy(true)} className="w-full text-left rounded-xl border border-[var(--k-border)] p-3 hover:border-[rgba(var(--accent-rgb),0.35)] transition-colors">
              <p className="text-sm font-medium">Privacy checkup</p>
              <p className="text-xs text-muted-foreground">Control your privacy and choose the right settings for you</p>
            </button>
          )}
        </div>
      ),
    },
    {
      id: 'lists',
      icon: Contact,
      title: 'Lists',
      subtitle: 'Manage people and groups',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>People</SectionLabel>
            <div className="mt-1">
              <ContactsQuickList onOpen={openConversation} />
            </div>
          </div>
          <div>
            <SectionLabel>Your lists</SectionLabel>
            <div className="mt-1">
              <BroadcastManager showSend={false} />
            </div>
          </div>
          <div>
            <SectionLabel>Communities</SectionLabel>
            <div className="mt-1">
              <CommunitiesQuickList onOpen={openConversation} />
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 'chats',
      icon: MessageSquare,
      title: 'Chats',
      subtitle: 'Chat history, backup',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Chat settings</SectionLabel>
            <div className="mt-1 space-y-2">
              <ToggleRow k="enter_to_send" label="Enter is send" desc="Enter key will send your message" />
              <SelectRow
                k="chat_font_size"
                label="Font size"
                desc="Message text size in the conversation view"
                options={[
                  { id: 'small', label: 'Small' },
                  { id: 'medium', label: 'Medium' },
                  { id: 'large', label: 'Large' },
                ]}
              />
              <ToggleRow k="typing_indicators" label="Typing indicators" desc="Others see when you type; off is enforced by the server" />
              <InfoRow title="Voice message transcripts" sub="Tap Transcribe under any voice message to read it as text." />
              <InfoRow title="Sticker suggestions" sub="Suggestions while typing aren't available yet." />
            </div>
          </div>
          <div>
            <SectionLabel>Archived chats</SectionLabel>
            <InfoRow title="Keep chats archived" sub="Archived chats stay archived in the chat list — open one to unarchive it." />
          </div>
          <div>
            <SectionLabel>Chat backup</SectionLabel>
            <div className="mt-1">
              <BackupManager />
            </div>
            <InfoRow title="Transfer chats" sub="Move to a new device with Download backup → Restore file on the new login." />
          </div>
        </div>
      ),
    },
    {
      id: 'appearance',
      icon: Palette,
      title: 'Appearance',
      subtitle: 'Chat theme, app icon, app theme',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Default chat theme</SectionLabel>
            <div className="mt-1.5 flex items-center gap-3">
              <span
                className="w-10 h-10 rounded-lg border border-subtle shrink-0 bg-cover bg-center"
                style={
                  chatWallpaper === 'custom' && customWallpaperUrl()
                    ? { backgroundImage: `url(${customWallpaperUrl()})` }
                    : wallpaperStyle(chatWallpaper)
                }
              />
              <p className="text-xs text-muted-foreground">Your current wallpaper, live in every chat. Change it below.</p>
            </div>
          </div>
          <AppearanceSettings />
          <InfoRow title="App icon" sub="Custom app icons aren't available on web yet." />
          <div>
            <SectionLabel>AI model</SectionLabel>
            <AiModelPicker />
          </div>
        </div>
      ),
    },
    {
      id: 'broadcasts',
      icon: Megaphone,
      title: 'Broadcasts',
      subtitle: 'Manage lists and send broadcasts',
      body: <BroadcastManager showSend />,
    },
    {
      id: 'notifications',
      icon: Bell,
      title: 'Notifications',
      subtitle: 'Message, group & call tones',
      body: <NotificationSettings />,
    },
    {
      id: 'storage',
      icon: HardDrive,
      title: 'Storage and data',
      subtitle: 'Network usage, auto-download',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Manage storage</SectionLabel>
            {storageState === 'error' ? (
              <div className="settings-inline-state"><p>Storage could not be measured.</p><button type="button" onClick={loadStorage}>Try again</button></div>
            ) : storage ? (
              <div className="mt-1.5 rounded-xl border border-[var(--k-border)] p-3 space-y-1.5">
                {(['Images', 'Videos', 'Audio', 'Files'] as const).map((label) => (
                  <div key={label} className="flex justify-between text-xs"><span>{label}</span><span>{((Number(storage[label.toLowerCase()]) || 0) / 1024 / 1024).toFixed(1)} MB</span></div>
                ))}
                <div className="border-t border-[var(--k-border)]/40 pt-1.5 flex justify-between text-xs font-medium"><span>Total</span><span>{((Number(storage.total) || 0) / 1024 / 1024).toFixed(1)} MB</span></div>
                <p className="text-[11px] text-muted-foreground">Media you sent, stored on the server.</p>
                {(storage.by_conversation || []).length > 0 && (
                  <div className="border-t border-[var(--k-border)]/40 pt-1.5 space-y-1">
                    <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">By chat</p>
                    {(storage.by_conversation || []).map((c: any) => (
                      <div key={c.conversation_id} className="flex justify-between text-xs gap-2">
                        <span className="truncate">{c.title}</span>
                        <span className="shrink-0 text-muted-foreground">{c.files ?? 0} files · {((Number(c.bytes) || 0) / 1024 / 1024).toFixed(1)} MB</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p role="status" className="text-xs text-muted-foreground mt-1">Measuring storage…</p>
            )}
            <div className="mt-2">
              <ToggleRow k="data_saver" label="Data saver" desc="Media stays tap-to-load even when auto-download is on" />
            </div>
            <button type="button" onClick={() => setConfirm('clear-cache')} className="mt-2 w-full flex items-center justify-center gap-2 min-h-[44px] rounded-lg bg-background border border-[var(--k-border)] hover:bg-muted transition-colors text-sm">
              <Trash className="w-4 h-4" /> Clear cache (keeps you signed in)
            </button>
            {cacheMsg && <p role="status" aria-live="polite" className="text-xs text-center text-muted-foreground mt-1">{cacheMsg}</p>}
            <button type="button" onClick={() => setConfirm('clear-local')} className="mt-2 w-full flex items-center justify-center gap-2 min-h-[44px] rounded-lg bg-destructive/10 border border-destructive/20 text-destructive hover:bg-destructive/20 transition-colors text-sm">
              <Trash className="w-4 h-4" /> Clear local data (signs you out)
            </button>
          </div>
          <div>
            <SectionLabel>Network usage</SectionLabel>
            <p className="text-xs text-muted-foreground mt-1">Per-chat network stats aren&apos;t tracked yet.</p>
            <InfoRow title="Use less data for calls" sub="Calls are peer-to-peer — there's no saver mode yet." />
            <InfoRow title="Proxy" value="Off" sub="Proxy support isn't available yet." />
          </div>
          <div>
            <SectionLabel>Media upload quality</SectionLabel>
            <SelectRow
              k="media_upload_quality"
              label="Media upload quality"
              desc="Standard makes photos smaller and faster to send. Photos only — videos and files always send at original quality."
              options={[
                { id: 'standard', label: 'Standard (smaller, faster)' },
                { id: 'original', label: 'Original' },
              ]}
            />
          </div>
          <div>
            <SectionLabel>Auto-download quality</SectionLabel>
            <InfoRow title="Auto-download quality" value="Auto" sub="Quality follows the master switch below." />
            <div className="mt-1">
              <ToggleRow k="media_auto_download" label="Auto-download media" desc="Voice notes always download automatically" />
            </div>
          </div>
          <div>
            <SectionLabel>Media auto-download</SectionLabel>
            <p className="text-xs text-muted-foreground mt-1">One switch covers mobile data, Wi-Fi and roaming.</p>
          </div>
        </div>
      ),
    },
    {
      id: 'parental',
      icon: ShieldCheck,
      title: 'Parental controls',
      subtitle: 'Settings for your family',
      body: (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">There are no separate parental controls — family safety lives in Privacy → App lock.</p>
          <button
            onClick={() => jumpToRow('privacy')}
            className="w-full py-2 rounded-xl btn-primary text-sm font-medium"
          >
            Open Privacy → App lock
          </button>
        </div>
      ),
    },
    {
      id: 'accessibility',
      icon: Accessibility,
      title: 'Accessibility',
      subtitle: 'Increase contrast, animation',
      body: (
        <div className="space-y-2">
          <SelectRow
            k="chat_font_size"
            label="Increase text size"
            desc="Large message text is easier to read — same setting as Chats → Font size"
            options={[
              { id: 'small', label: 'Small' },
              { id: 'medium', label: 'Medium' },
              { id: 'large', label: 'Large' },
            ]}
          />
          <SelectRow
            k="message_density"
            label="Message spacing"
            desc="Comfortable breathes; compact fits more on screen"
            options={[
              { id: 'comfortable', label: 'Comfortable' },
              { id: 'compact', label: 'Compact' },
            ]}
          />
          <ToggleRow k="reduce_motion" label="Reduce motion" desc="Calmer animation on this device. Your system setting is always respected too." />
          <SelectRow
            k="motion_intensity"
            label="Motion intensity"
            desc="Calm is subtle, Expressive adds stagger, pops and parallax on this device"
            options={[
              { id: 'calm', label: 'Calm' },
              { id: 'standard', label: 'Standard' },
              { id: 'expressive', label: 'Expressive' },
            ]}
          />
          <ToggleRow k="vibrate_enabled" label="Haptics" desc="Short buzz when a gesture completes (mobile)" />
          <ToggleRow k="reduce_transparency" label="Reduce transparency" desc="Solid panels instead of blurred glass on this device" />
          <ToggleRow k="larger_text" label="Larger text" desc="Bigger interface text on this device" />
          <ToggleRow k="high_contrast" label="High contrast" desc="Stronger text, borders and focus rings on this device" />
          <div className="text-xs text-muted-foreground space-y-1.5">
            <p className="font-semibold text-foreground">Gesture guide</p>
            <p>Gestures always have a button alternative with the same action:</p>
            <ul className="list-disc pl-4 space-y-1">
              <li>Swipe a chat right for Pin/Mute, left for Archive — or use its ⋯ menu. Undo appears after each action.</li>
              <li>Pull the chat list down to refresh — or tap the Refresh chats button above the chat list.</li>
              <li>Swipe a message right to reply, left for reactions; double-tap hearts it.</li>
              <li>Long-press chats, messages, channels, communities, calls and status for quick actions.</li>
              <li>Hold the mic to record: slide left to cancel, slide up to lock hands-free.</li>
              <li>Hold a status to pause; swipe for the next person. Pinch photos to zoom, drag to pan.</li>
              <li>Swipe the bottom bar or any tab strip to switch sections; swipe a panel header right to go back.</li>
              <li>Pinch in a chat to change message text size. Swipe a notification away to dismiss it.</li>
            </ul>
            <p className="font-semibold text-foreground pt-1">Keyboard shortcuts</p>
            <ul className="list-disc pl-4 space-y-1">
              <li>Ctrl/⌘ K — command palette (jump to any section or action)</li>
              <li>Esc — close the topmost menu, sheet or panel</li>
              <li>Arrow keys / Home / End — move inside menus and tabs</li>
              <li>Enter — send (Shift+Enter for a new line)</li>
            </ul>
            <p>High contrast above works alongside your system contrast and forced-colours settings, which are always respected.</p>
          </div>
        </div>
      ),
    },
    {
      id: 'language',
      icon: Globe,
      title: 'App language',
      subtitle: 'English now — more languages coming',
      body: <LanguagePicker />,
    },
    {
      id: 'help',
      icon: HelpCircle,
      title: 'Help and feedback',
      subtitle: 'Help centre, contact us, privacy policy',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Help centre</SectionLabel>
            <p className="text-xs text-muted-foreground mt-1">New chats, groups, broadcasts, channels and communities all live under Chats → ⋮. Settings save as you change them; device-only options say so, and a failed save is put back with a message.</p>
            <button onClick={copyFeedbackInfo} className="mt-2 w-full py-2 rounded-xl bg-background border border-[var(--k-border)] text-sm hover:bg-muted transition-colors">
              Copy debug info
            </button>
            {feedbackMsg && <p className="text-xs text-center text-muted-foreground mt-1">{feedbackMsg}</p>}
          </div>
          <div>
            <SectionLabel>Send feedback</SectionLabel>
            <div className="mt-1.5">
              <FeedbackForm
                appVersion={[buildInfo.version, buildInfo.commit].filter(Boolean).join(' ') || undefined}
              />
            </div>
          </div>
          <div>
            <SectionLabel>Terms and privacy policy</SectionLabel>
            <p className="text-xs text-muted-foreground mt-1">Kronizen keeps your messages between you and the people you send them to. No ads, no message selling, no phone-number directory.</p>
          </div>
          <div>
            <SectionLabel>Channel reports</SectionLabel>
            <p className="text-xs text-muted-foreground mt-1">Nothing to review — channel reporting isn&apos;t available yet.</p>
          </div>
          <div>
            <SectionLabel>App info</SectionLabel>
            <div className="mt-1 space-y-1.5">
              {buildInfoState === 'error' ? (
                <div className="settings-inline-state"><p>App info could not be loaded.</p><button type="button" onClick={loadBuildInfo}>Try again</button></div>
              ) : (
                <>
                  <div className="flex justify-between text-xs"><span className="text-muted-foreground">Service</span><span>{buildInfo.service || '…'}</span></div>
                  <div className="flex justify-between text-xs"><span className="text-muted-foreground">Version</span><span>{buildInfo.version || '…'}</span></div>
                  <div className="flex justify-between text-xs"><span className="text-muted-foreground">Commit</span><span>{buildInfo.commit || '…'}</span></div>
                </>
              )}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: 'invite',
      icon: Users,
      title: 'Invite a friend',
      subtitle: 'Share Kronizen with people you know',
      body: <InviteSection />,
    },
    ...((user as any)?.is_admin
      ? [
          {
            id: 'moderation',
            icon: ShieldAlert,
            title: 'Moderation',
            subtitle: 'Reports queue and user safety',
            body: (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Review user reports and manage accounts from the moderation console.
                </p>
                <Link
                  to="/admin"
                  className="block w-full text-center py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold min-h-[44px] leading-[44px]"
                >
                  Open moderation console
                </Link>
              </div>
            ),
          } as Row,
        ]
      : []),
    {
      id: 'updates',
      icon: Smartphone,
      title: 'App updates',
      subtitle: 'Version info and reload for the latest',
      body: (
        <div className="space-y-1.5">
          {buildInfoState === 'error' ? (
            <div className="settings-inline-state"><p>Version info could not be loaded.</p><button type="button" onClick={loadBuildInfo}>Try again</button></div>
          ) : (
            <>
              <div className="flex justify-between text-xs"><span className="text-muted-foreground">Version</span><span>{buildInfo.version || '…'}</span></div>
              <div className="flex justify-between text-xs"><span className="text-muted-foreground">Build</span><span>{buildInfo.commit || '…'}</span></div>
            </>
          )}
          <button onClick={() => window.location.reload()} className="w-full py-2 rounded-xl bg-background border border-[var(--k-border)] text-sm hover:bg-muted transition-colors">
            Check for updates
          </button>
          <p className="text-xs text-muted-foreground text-center">The web app updates itself on every deploy — reloading pulls the latest build.</p>
        </div>
      ),
    },
    {
      id: 'install',
      icon: Download,
      title: 'Install app',
      subtitle: 'Home-screen app with offline shell',
      body: <PwaInstallSection />,
    },
    {
      id: 'accounts',
      icon: InfinityIcon,
      title: 'Account Center',
      subtitle: 'Control your experience across Kronizen and more',
      body: (
        <div className="space-y-3">
          <div>
            <SectionLabel>Profiles and personal details</SectionLabel>
            <div className="mt-1.5 flex items-center gap-3">
              {user?.avatar_url ? (
                <img src={user.avatar_url} alt="" className="w-12 h-12 rounded-full object-cover ring-2 ring-[var(--k-border)] shrink-0" />
              ) : (
                <div className="w-12 h-12 rounded-full gradient-primary flex items-center justify-center text-white text-lg font-extrabold shrink-0">
                  {(user?.display_name || user?.username || '?')[0].toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <p className="text-sm font-bold truncate">{user?.display_name}</p>
                <p className="text-xs text-muted-foreground truncate">@{user?.username}</p>
              </div>
            </div>
          </div>
          <div>
            <SectionLabel>Your information</SectionLabel>
            <div className="mt-1 space-y-1.5">
              <div className="flex justify-between text-xs"><span className="text-muted-foreground">Email</span><span className="font-medium truncate ml-2">{user?.email || '—'}</span></div>
              <div className="flex justify-between text-xs"><span className="text-muted-foreground">Verified</span><span className="font-medium">{(user as any)?.email_verified ? 'Yes' : 'Not yet'}</span></div>
            </div>
          </div>
          <div>
            <SectionLabel>Manage accounts</SectionLabel>
            <div className="mt-1 space-y-2">
              {sessions.length > 1 && (
                <button onClick={() => setConfirm('logout-others')} className="w-full py-2 rounded-xl bg-background border border-[var(--k-border)] text-sm hover:bg-muted transition-colors">
                  Log out other sessions
                </button>
              )}
              <button type="button" onClick={() => setConfirm('logout')} className="w-full min-h-[44px] flex items-center justify-center gap-2 py-2.5 rounded-xl font-medium bg-destructive/10 text-destructive border border-destructive/20 hover:bg-destructive/25 transition-colors text-sm">
                <LogOut className="w-4 h-4" /> Log out
              </button>
              <button
                type="button"
                ref={deleteBtnRef}
                onClick={() => { setDeleteError(null); setShowDeleteAccount(true) }}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 py-2.5 rounded-xl font-medium bg-destructive/10 text-destructive border border-destructive/20 hover:bg-destructive/25 transition-colors text-sm"
              >
                <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete account
              </button>
              <p className="text-xs text-muted-foreground">
                Deleting scrubs your profile and revokes every session. Messages you already sent remain, shown as from a deleted user. This cannot be undone.
              </p>
              <p className="text-xs text-muted-foreground text-center">One account per device — log out to switch accounts.</p>
            </div>
          </div>
        </div>
      ),
    },
  ]

  const filtered = useMemo(() => {
    if (!query.trim()) return rows
    return rows.filter((r) =>
      settingsSearchMatches(query, [r.title, r.subtitle || '', ROW_GROUP[r.id] || '', ROW_KEYWORDS[r.id] || '']),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sessions, blocked, storage, buildInfo, buildInfoState, showPrivacy, currentPwd, newPwd, pwdMsg, feedbackMsg, sessionsState, storageState, blockedState, actionMsg])

  const scrollClass = layout === 'page' ? 'settings13 settings50 settings13-page min-h-screen bg-background' : 'settings13 settings50 h-full flex flex-col bg-card'
  // Phase 50.1: one page per category; Account Center is its own page
  // (not a row inside Account). Search results group by destination page.
  const PAGE_ORDER = ['Account Center', ...GROUP_ORDER]
  const grouped = PAGE_ORDER
    .map((group) => ({ group, rows: filtered.filter((r) => pageForRow(r.id) === group) }))
    .filter((g) => g.rows.length > 0)
  const PAGE_META: Record<string, { icon: any; tone: string; sub: string }> = {
    'Account Center': { icon: InfinityIcon, tone: 'indigo', sub: 'Profile, email, sessions and delete account' },
    'Account': { icon: KeyRound, tone: 'violet', sub: GROUP_SUB['Account'] },
    'Privacy and safety': { icon: Lock, tone: 'green', sub: GROUP_SUB['Privacy and safety'] },
    'Notifications': { icon: Bell, tone: 'amber', sub: GROUP_SUB['Notifications'] },
    'Appearance and accessibility': { icon: Palette, tone: 'pink', sub: GROUP_SUB['Appearance and accessibility'] },
    'Chats and media': { icon: MessageSquare, tone: 'teal', sub: GROUP_SUB['Chats and media'] },
    'Storage and data': { icon: HardDrive, tone: 'slate', sub: GROUP_SUB['Storage and data'] },
    'Help and about': { icon: HelpCircle, tone: 'cyan', sub: GROUP_SUB['Help and about'] },
  }
  const pageRows = activePage
    ? rows.filter((r) => pageForRow(r.id) === activePage)
    : []
  const renderSettingsRow = (r: Row, mode: 'page' | 'search') => {
    const Icon = r.icon
    const isOpen = mode === 'page' && openRow === r.id
    return (
      <div key={r.id} className="settings13-row-wrap">
        <button
          type="button"
          id={mode === 'page' ? `settings-row-${r.id}` : undefined}
          aria-expanded={mode === 'page' ? isOpen : undefined}
          aria-controls={mode === 'page' ? `settings-detail-${r.id}` : undefined}
          onClick={() => {
            if (mode === 'search') { jumpToRow(r.id); return }
            setOpenRow(isOpen ? null : r.id)
            if (!isOpen) {
              requestAnimationFrame(() => {
                document.getElementById(`settings-row-${r.id}`)?.scrollIntoView({
                  block: 'start',
                  behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
                })
              })
            }
          }}
          className="settings13-row"
        >
          <span className="settings13-row-icon" data-tone={ROW_TONE[r.id] || 'violet'} aria-hidden="true"><Icon className="w-[22px] h-[22px]" /></span>
          <span className="settings13-row-text">
            <span className="settings13-row-title">{t(r.title)}</span>
            {r.subtitle && <span className="settings13-row-sub">{r.subtitle}</span>}
          </span>
          <span className="settings50-chevron-wrap" aria-hidden="true"><ChevronRight className={`settings13-chevron ${isOpen ? 'open' : ''}`} /></span>
        </button>
        {isOpen && r.body && (
          <div id={`settings-detail-${r.id}`} className="settings13-detail">
            {r.body}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={scrollClass}>
      <div className={layout === 'page' ? 'settings-page-scroll max-w-3xl mx-auto flex flex-col min-h-screen' : 'flex flex-col h-full min-h-0'}>
        <PanelHeader
          className="settings-topbar sticky top-0 z-20 shrink-0"
          title={activePage ? t(activePage) : t('Settings')}
          leading={activePage
            ? <BackButton label="Back to settings" onClick={goSettingsHome} />
            : <BackButton label="Back to chats" onClick={onBack} />}
          actions={activePage ? undefined : <>
            <button type="button" ref={shareBtnRef} onClick={() => setShowQr(true)} className="panel-nav-btn" aria-label="Share profile link" title="Share profile link">
              <Link2 className="panel-nav-icon" aria-hidden="true" />
            </button>
            <button type="button" onClick={startEdit} className="panel-nav-btn" aria-label="Edit profile" title="Edit profile">
              <Pencil className="panel-nav-icon" aria-hidden="true" />
            </button>
          </>}
        />

        <div ref={settingsScrollRef} className={layout === 'page' ? 'flex-1' : 'settings-scroll flex-1 overflow-y-auto min-h-0'}>
          <div className="settings13-content">
            {!activePage && (<>
            <div className="settings13-search">
              <span className="settings50-search-icon" aria-hidden="true"><Search className="w-5 h-5" /></span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Search settings — password, theme, quiet hours…')}
                aria-label={t('Search settings')}
              />
              {query && (
                <button type="button" onClick={() => setQuery('')} aria-label="Clear settings search">
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
            {!query.trim() && (
              <div className="settings50-chips" aria-label="Quick jumps">
                <button type="button" className="settings50-chip" onClick={() => jumpToRow('privacy')}><Lock className="w-4 h-4" aria-hidden="true" /> Privacy</button>
                <button type="button" className="settings50-chip" onClick={() => jumpToRow('notifications')}><Bell className="w-4 h-4" aria-hidden="true" /> Notifications</button>
                <button type="button" className="settings50-chip" onClick={() => jumpToRow('appearance')}><Palette className="w-4 h-4" aria-hidden="true" /> Appearance</button>
                <button type="button" className="settings50-chip" onClick={() => jumpToRow('storage')}><HardDrive className="w-4 h-4" aria-hidden="true" /> Storage</button>
              </div>
            )}
            {query.trim() && (
              <p role="status" aria-live="polite" className="settings13-result-count">
                {filtered.length} {filtered.length === 1 ? 'setting' : 'settings'} matching “{query.trim()}”
              </p>
            )}
            </>)}
            {(notice || actionMsg) && (
              <p role="status" aria-live="polite" className="settings13-notice">{actionMsg || notice}</p>
            )}

            {/* Phase 50.1 compact profile row (Settings home only):
                Krishna said the hero was too big and the email/device/
                media chips were unnecessary — small avatar, name,
                handle, about, Edit/Share only. */}
            {!activePage && !query.trim() && (
            <section className="settings13-profile" aria-label="Your profile">
              <span className="settings50-bird-wash" aria-hidden="true"><BrandLogo size={96} /></span>
              <div className="settings13-profile-main">
                {user?.avatar_url ? (
                  <img src={user.avatar_url} alt="" className="settings13-avatar" />
                ) : (
                  <div className="settings13-avatar settings13-avatar-fallback" aria-hidden="true">
                    {(user?.display_name || user?.username || '?')[0].toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="settings13-profile-name">{user?.display_name || 'Your name'}</p>
                  <button type="button" onClick={copyHandle} className="settings13-handle" title="Copy handle">
                    @{user?.username || 'handle'} <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                  {user?.about && !editing && <p className="settings13-about">{displayAbout(user.about)}</p>}
                </div>
              </div>
              {!editing && (
                <div className="settings50-hero-actions">
                  <button type="button" onClick={startEdit} className="settings50-hero-primary">
                    <Pencil className="w-4 h-4" aria-hidden="true" /> {t('Edit profile')}
                  </button>
                  <button type="button" onClick={() => setShowQr(true)} className="settings50-hero-secondary">
                    <QrCode className="w-4 h-4" aria-hidden="true" /> Share profile
                  </button>
                </div>
              )}
              {editing && (
                <div className="settings13-edit">
                  <div>
                    <div className="settings13-field-head">
                      <label htmlFor="settings-display-name">Display name</label>
                      <span>{editName.length}/100</span>
                    </div>
                    <input
                      id="settings-display-name"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') saveProfile(); if (e.key === 'Escape') setEditing(false) }}
                      placeholder="Display name"
                      maxLength={100}
                      aria-invalid={!editName.trim()}
                      className="settings13-field"
                    />
                    {!editName.trim() && <p className="settings13-error">Display name is required.</p>}
                  </div>
                  <div>
                    <div className="settings13-field-head">
                      <label htmlFor="settings-about">About</label>
                      <span>{editAbout.length}/140</span>
                    </div>
                    <input
                      id="settings-about"
                      value={editAbout}
                      onChange={(e) => setEditAbout(e.target.value.slice(0, 140))}
                      onKeyDown={(e) => { if (e.key === 'Enter') saveProfile(); if (e.key === 'Escape') setEditing(false) }}
                      placeholder="About"
                      maxLength={140}
                      className="settings13-field"
                    />
                  </div>
                  {profileMsg && <p role="alert" className="settings13-error">{profileMsg}</p>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={saveProfile}
                      disabled={savingProfile || !editName.trim()}
                      className="settings13-primary-btn"
                    >
                      <Check className="w-4 h-4" aria-hidden="true" /> {savingProfile ? 'Saving…' : 'Save profile'}
                    </button>
                    <button type="button" onClick={() => setEditing(false)} className="settings13-secondary-btn">
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>
            )}

            {!activePage && !query.trim() && (
              <nav className="settings501-categories" aria-label="Settings categories">
                <div className="settings13-card">
                  {PAGE_ORDER.map((page) => {
                    const meta = PAGE_META[page]
                    const Icon = meta.icon
                    const count = rows.filter((r) => pageForRow(r.id) === page).length
                    return (
                      <div key={page} className="settings13-row-wrap">
                        <button
                          type="button"
                          id={`settings-category-${pageSlug(page)}`}
                          onClick={() => openPage(page)}
                          className="settings13-row settings501-category"
                          aria-label={`${page}, ${count} ${count === 1 ? 'setting' : 'settings'}`}
                        >
                          <span className="settings13-row-icon" data-tone={meta.tone} aria-hidden="true"><Icon className="w-[22px] h-[22px]" /></span>
                          <span className="settings13-row-text">
                            <span className="settings13-row-title">{t(page)}</span>
                            <span className="settings13-row-sub">{meta.sub}</span>
                          </span>
                          <span className="settings13-group-count" aria-hidden="true">{count}</span>
                          <span className="settings50-chevron-wrap" aria-hidden="true"><ChevronRight className="settings13-chevron" /></span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </nav>
            )}

            {activePage && (
              <section className="settings501-page" aria-label={activePage}>
                <h2 ref={pageHeadingRef} tabIndex={-1} className="settings501-page-title">{t(activePage)}</h2>
                <p className="settings13-group-sub settings501-page-sub">{PAGE_META[activePage]?.sub}</p>
                <div className="settings13-card">
                  {activePage === 'Account Center'
                    ? pageRows.map((r) => (
                        <div key={r.id} id={`settings-row-${r.id}`} className="settings13-detail settings501-account-detail">
                          {r.body}
                        </div>
                      ))
                    : pageRows.map((r) => renderSettingsRow(r, 'page'))}
                </div>
              </section>
            )}

            {!activePage && query.trim() && grouped.map(({ group, rows: groupRows }) => (
              <section key={group} className="settings13-group" aria-label={group}>
                <div className="settings13-group-head">
                  <div>
                    <h2 className="settings13-group-title">{t(group)}</h2>
                    <p className="settings13-group-sub">{PAGE_META[group]?.sub}</p>
                  </div>
                  <span className="settings13-group-count" aria-label={`${groupRows.length} settings`}>{groupRows.length}</span>
                </div>
                <div className="settings13-card">
                  {groupRows.map((r) => renderSettingsRow(r, 'search'))}
                </div>
              </section>
            ))}
            {!activePage && query.trim() && filtered.length === 0 && (
              <div className="settings13-empty">
                <p>No settings match “{query}”.</p>
                <button type="button" onClick={() => setQuery('')}>Clear search</button>
              </div>
            )}
            {!activePage && !query.trim() && (
              <>
                <button type="button" onClick={() => setConfirm('logout')} className="settings50-logout">
                  <LogOut className="w-5 h-5" aria-hidden="true" /> Log out
                </button>
                <footer className="settings50-footer">
                  <BrandLogo size={44} />
                  <p className="settings50-footer-name">Kronizen</p>
                  <p className="settings50-footer-tag">
                    Connect. Chat. Share.{buildInfo.version ? ` · Version ${buildInfo.version}` : ''}
                  </p>
                </footer>
              </>
            )}
          </div>
        </div>
      </div>

      {sessionConfirm && (
        <ConfirmDialog
          title="Log out this session?"
          body={`“${sessionConfirm.device_info || sessionConfirm.device || 'Unknown device'}” will be signed out and will need to sign in again.`}
          confirmLabel="Log out session"
          onCancel={() => setSessionConfirm(null)}
          onConfirm={async () => { const id = sessionConfirm.id; setSessionConfirm(null); await handleDeleteSession(id) }}
        />
      )}
      {confirm === 'logout' && (
        <ConfirmDialog
          title="Log out of Kronizen?"
          body="You will need to sign in again on this device. Your chats and account stay saved."
          confirmLabel="Log out"
          onCancel={() => setConfirm(null)}
          onConfirm={handleLogout}
        />
      )}
      {confirm === 'logout-others' && (
        <ConfirmDialog
          title="Log out other sessions?"
          body="Every other signed-in browser or app will be signed out. This device stays signed in."
          confirmLabel="Log out others"
          onCancel={() => setConfirm(null)}
          onConfirm={handleLogoutOthers}
        />
      )}
      {confirm === 'clear-cache' && (
        <ConfirmDialog
          title="Clear cache?"
          body="Downloaded app files cached on this device are removed and fetched fresh next load. You stay signed in; chats, settings and your app-lock PIN are not touched."
          confirmLabel="Clear cache"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null)
            try {
              const keys = 'caches' in window ? await caches.keys() : []
              await Promise.all(keys.map((k) => caches.delete(k)))
              setCacheMsg(keys.length ? `Cache cleared (${keys.length} cache${keys.length === 1 ? '' : 's'}).` : 'No cache stored on this device.')
            } catch {
              setCacheMsg('Cache could not be cleared in this browser.')
            }
          }}
        />
      )}
      {confirm === 'clear-local' && (
        <ConfirmDialog
          title="Clear local data?"
          body="This signs you out and removes your app-lock PIN and local settings on this device. Your Kronizen account and chats on the server are not deleted."
          confirmLabel="Clear local data"
          onCancel={() => setConfirm(null)}
          onConfirm={() => { localStorage.clear(); window.location.reload() }}
        />
      )}

      {showDeleteAccount && (
        <div className="confirm-scrim" onClick={closeDeleteAccount}>
          <div
            ref={deleteDialogRef}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-account-title"
            aria-describedby="delete-account-body"
            className="confirm-card"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="delete-account-title" className="confirm-title">Delete your account?</h2>
            <p id="delete-account-body" className="confirm-body">
              Your profile is scrubbed and every session is revoked, so you are signed out everywhere.
              Messages you already sent remain in those chats, shown as from a deleted user.
              This cannot be undone.
            </p>
            <div className="delete-account-fields17">
              {showDeletePassword && (
                <label className="delete-account-field17">
                  <span>Password{deletePasswordRequired ? '' : ' (leave blank if you signed in with Google)'}</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={deletePassword}
                    disabled={deleteBusy}
                    onChange={(e) => setDeletePassword(e.target.value)}
                  />
                </label>
              )}
              <label className="delete-account-field17">
                <span>Type your username (@{user?.username}) to confirm</span>
                <input
                  type="text"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={deleteConfirmation}
                  disabled={deleteBusy}
                  onChange={(e) => setDeleteConfirmation(e.target.value)}
                />
              </label>
              {deleteError && <p role="alert" className="delete-account-error17">{deleteError}</p>}
            </div>
            <div className="confirm-actions">
              <button type="button" autoFocus disabled={deleteBusy} onClick={closeDeleteAccount} className="confirm-cancel">
                Cancel
              </button>
              <button type="button" disabled={!canDeleteAccount} onClick={() => void handleDeleteAccount()} className="confirm-danger">
                {deleteBusy ? 'Deleting…' : 'Delete account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showQr && (
        <div className="confirm-scrim" onClick={closeShare}>
          <div ref={qrDialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="profile-link-title" className="settings13-link-dialog" onClick={(e) => e.stopPropagation()}>
            <DialogHeader titleId="profile-link-title" title="Share profile" closeLabel="Close share profile" onClose={closeShare} />
            <QRProfile username={user?.username || ''} displayName={user?.display_name} />
          </div>
        </div>
      )}
    </div>
  )
}
