import { useMemo, useState } from 'react'
import { useChatStore } from '../store/chat'
import { Bell, BellOff, CheckCheck, Search, Users, X } from 'lucide-react'
import { extendedApi } from '../services/api'
import { prettyPreview } from '../utils/messageEffects'
import { formatTime, initials } from '../utils/format'
import './phase32-panels.css'
import './phase34-panels.css'
import { ConfirmDialog } from './ConfirmDialog'
import { useEscapeKey } from '../hooks/useDismiss'

type Filter = 'all' | 'groups' | 'direct'

function previewOf(c: any): string {
  const lm = c.last_message
  const text = prettyPreview(lm?.content)
  if (typeof text === 'string' && text.trim()) return text
  if (lm?.message_type && lm.message_type !== 'text') return `New ${lm.message_type} message`
  return 'New message'
}

function dayBucket(iso?: string | null): 'today' | 'yesterday' | 'earlier' {
  if (!iso) return 'earlier'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'earlier'
  const start = new Date(); start.setHours(0, 0, 0, 0)
  const day = new Date(d); day.setHours(0, 0, 0, 0)
  const diff = Math.round((start.getTime() - day.getTime()) / 86400000)
  return diff <= 0 ? 'today' : diff === 1 ? 'yesterday' : 'earlier'
}

/**
 * Notifications (Phase 32): the unread-conversation inbox, honestly.
 * There is no per-notification backend record — unread state lives on
 * conversations and the only write is mark-all-read
 * (`POST /api/notifications/mark-read`) — so there is deliberately no
 * per-item dismiss/clear here; opening a chat or Mark all as read are
 * the real actions. Search + group/direct filter + Today/Earlier
 * grouping are client-side over the already-loaded conversation list.
 */
export function NotificationPanel({ onClose, onSelect }: { onClose: () => void; onSelect: (cid: number) => void }) {
  const conversations = useChatStore((s) => s.conversations)
  const loadingConvs = useChatStore((s) => s.loadingConvs)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [marking, setMarking] = useState(false)
  const [markError, setMarkError] = useState<string | null>(null)
  const [confirmMarkAll, setConfirmMarkAll] = useState(false)
  useEscapeKey(() => { setQuery(''); setFilter('all') }, !!query || filter !== 'all')

  const unread = useMemo(
    () =>
      conversations
        .filter((c) => c.unread_count > 0)
        .slice()
        .sort((a, b) =>
          String(b.last_message?.created_at || b.updated_at || '').localeCompare(
            String(a.last_message?.created_at || a.updated_at || ''),
          ),
        ),
    [conversations],
  )
  const total = unread.reduce((a, b) => a + b.unread_count, 0)
  const groupCount = unread.filter((c) => c.is_group).length

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return unread.filter((c) => {
      if (filter === 'groups' && !c.is_group) return false
      if (filter === 'direct' && c.is_group) return false
      if (!q) return true
      return `${c.title || ''} ${previewOf(c)}`.toLowerCase().includes(q)
    })
  }, [unread, query, filter])
  const when = (c: any) => c.last_message?.created_at || c.updated_at
  const groups: { label: string; items: any[] }[] = [
    { label: 'Today', items: visible.filter((c) => dayBucket(when(c)) === 'today') },
    { label: 'Yesterday', items: visible.filter((c) => dayBucket(when(c)) === 'yesterday') },
    { label: 'Earlier', items: visible.filter((c) => dayBucket(when(c)) === 'earlier') },
  ].filter((g) => g.items.length > 0)
  const directCount = unread.length - groupCount

  const handleMarkAll = async () => {
    if (marking) return
    setMarking(true)
    setMarkError(null)
    try {
      const res = await extendedApi.markNotificationsRead()
      if (res && res.success === false) throw new Error('mark-read failed')
    } catch {
      setMarkError('Could not mark as read. Try again.')
      setMarking(false)
      return
    }
    try {
      await useChatStore.getState().fetchConversations()
    } catch {
      setMarkError('Marked as read, but the list could not refresh.')
    } finally {
      setMarking(false)
    }
  }

  const row = (c: any) => (
    <button
      key={c.id}
      aria-label={`Open ${c.title}, ${c.unread_count} unread`}
      onClick={() => onSelect(c.id)}
      className="kz32-card kz32-card-btn"
      style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 12 }}
    >
      <span className="kz34-unread-dot" aria-hidden="true" />
      <span className="kz32-icon-tile is-round" aria-hidden="true">
        {c.avatar_url ? <img src={c.avatar_url} alt="" loading="lazy" /> : initials(c.title || '?')}
      </span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className="truncate" style={{ fontSize: 14, fontWeight: 700 }}>{c.title || 'Chat'}</span>
          {c.is_group && <Users style={{ width: 13, height: 13, flexShrink: 0 }} className="kz32-meta" aria-hidden="true" />}
          {c.is_muted && <span className="kz34-muted-tag"><BellOff style={{ width: 11, height: 11, verticalAlign: -1 }} aria-hidden="true" /> Muted</span>}
        </span>
        <span className="truncate" style={{ display: 'block', fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 1 }}>
          {previewOf(c)}
        </span>
        <span className="kz32-meta" style={{ display: 'block', marginTop: 3 }}>
          {c.unread_count} new{c.last_message?.created_at ? ` · ${formatTime(c.last_message.created_at)}` : ''}
        </span>
      </span>
      <span className="kz32-badge" aria-hidden="true">{c.unread_count > 99 ? '99+' : c.unread_count}</span>
    </button>
  )

  return (
    <div className="kz32-panel" role="dialog" aria-label="Notifications">
      <div className="kz32-header">
        <div className="kz32-heading">
          <h2 className="kz32-title">
            <Bell aria-hidden="true" /> Notifications
            {total > 0 && <span className="kz32-count" aria-label={`${total} unread messages`}>{total > 99 ? '99+' : total}</span>}
          </h2>
          <p className="kz32-subtitle">
            {total > 0 ? `${total} unread in ${unread.length} chat${unread.length === 1 ? '' : 's'}` : 'Unread chats land here'}
          </p>
        </div>
        <button aria-label="Close notifications" title="Close" onClick={onClose} className="kz32-icon-btn">
          <X aria-hidden="true" />
        </button>
      </div>

      <div className="kz34-toolbar">
        <div className="kz32-search">
          <Search aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search notifications"
            aria-label="Search notifications"
            type="text"
            inputMode="search"
            autoComplete="off"
          />
          {query && (
            <button type="button" aria-label="Clear notification search" onClick={() => setQuery('')} className="kz342-search-clear">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="kz32-chips" role="group" aria-label="Filter notifications">
          {(
            [
              ['all', 'All', unread.length],
              ['groups', 'Groups', groupCount],
              ['direct', 'Direct', directCount],
            ] as [Filter, string, number][]
          ).map(([key, label, count]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)} className="kz32-chip">
              {label}<span className="kz34-chip-count">{count}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="kz32-scroll">
        {loadingConvs && conversations.length === 0 ? (
          <div aria-label="Loading notifications" aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="kz32-skeleton" />
            ))}
          </div>
        ) : unread.length === 0 && !query && filter === 'all' ? (
          <div className="kz32-empty">
            <Bell aria-hidden="true" />
            <p className="kz32-empty-title">No new notifications</p>
            <p>You&apos;re all caught up! Unread chats will land here.</p>
          </div>
        ) : visible.length === 0 ? (
          <div className="kz32-empty">
            <Search aria-hidden="true" />
            <p className="kz32-empty-title">Nothing matches</p>
            <p>No unread chat matches your search or filter.</p>
            <button
              className="kz32-ghost"
              onClick={() => {
                setQuery('')
                setFilter('all')
              }}
            >
              Show all unread
            </button>
          </div>
        ) : (
          <>
            {groups.map((g) => (
              <div key={g.label} style={{ display: 'contents' }}>
                <p className="kz32-section">{g.label}</p>
                {g.items.map(row)}
              </div>
            ))}
          </>
        )}
      </div>

      {total > 0 && (
        <div className="kz32-footer" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {markError && (
            <p role="alert" className="kz32-alert" style={{ textAlign: 'center' }}>
              {markError}
            </p>
          )}
          <button disabled={marking} onClick={() => setConfirmMarkAll(true)} className="kz32-cta">
            <CheckCheck aria-hidden="true" /> {marking ? 'Marking…' : 'Mark all as read'}
          </button>
        </div>
      )}
      {confirmMarkAll && (
        <ConfirmDialog
          title="Mark all as read?"
          body={`${total} unread message${total === 1 ? '' : 's'} in ${unread.length} chat${unread.length === 1 ? '' : 's'} will be marked as read. The messages themselves stay.`}
          confirmLabel="Mark all read"
          tone="primary"
          busy={marking}
          onCancel={() => setConfirmMarkAll(false)}
          onConfirm={() => { setConfirmMarkAll(false); void handleMarkAll() }}
        />
      )}
    </div>
  )
}
