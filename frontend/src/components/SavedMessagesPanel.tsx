import { useEffect, useMemo, useState } from 'react'
import { savedApi } from '../services/api'
import { Bookmark, BookmarkX, Search, X } from 'lucide-react'
import { formatTime } from '../utils/format'
import { prettyPreview } from '../utils/messageEffects'
import { useToastStore } from '../store/toast'
import './phase32-panels.css'
import './phase34-panels.css'
import { ConfirmDialog } from './ConfirmDialog'
import { useEscapeKey } from '../hooks/useDismiss'

function isCancel(err: any): boolean {
  return !!err && (err.code === 'ERR_CANCELED' || err.name === 'CanceledError' || err.name === 'AbortError')
}

type SavedTab = 'all' | 'text' | 'media' | 'links'
const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'voice', 'file', 'document', 'sticker', 'gif'])
function tabOf(it: any): Exclude<SavedTab, 'all'> {
  if (MEDIA_TYPES.has(String(it.message_type || '').toLowerCase())) return 'media'
  if (/https?:\/\/\S+/i.test(String(it.content || ''))) return 'links'
  return 'text'
}

function bodyOf(it: any): string {
  if (it.is_deleted) return 'Message deleted'
  const text = prettyPreview(it.content)
  if (typeof text === 'string' && text.trim()) return text
  if (it.message_type && it.message_type !== 'text') return `${it.message_type[0].toUpperCase()}${it.message_type.slice(1)} message`
  return 'Saved message'
}

/**
 * Saved Messages manager (PE-2C + Phase 32). Renders the REAL
 * backend-backed list (`GET /api/saved-messages`, `saved_at DESC`) and
 * reuses the existing save/unsave endpoints. Conversation titles come
 * from the already-loaded conversation list (the API returns only
 * `conversation_id`); unknown conversations fall back to "Chat".
 * Row taps call `onJump(cid, mid)` with BOTH ids so the shell can
 * perform the exact jump-to-message scroll+flash. Search is
 * client-side over the loaded list (content, sender, chat title).
 * Unsave only removes the row + toasts after the API confirms success.
 */
export function SavedMessagesPanel({ onClose, onJump, onUnsave, conversations }: {
  onClose: () => void
  onJump: (cid: number, mid: number) => void
  onUnsave?: (mid: number) => void
  conversations?: any[]
}) {
  const [items, setItems] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const [query, setQuery] = useState('')
  const [unsaving, setUnsaving] = useState<Set<number>>(new Set())
  const [tab, setTab] = useState<SavedTab>('all')
  const [unsaveTarget, setUnsaveTarget] = useState<any | null>(null)
  useEscapeKey(() => { setQuery(''); setTab('all') }, !!query || tab !== 'all')
  const toast = useToastStore((s) => s.push)

  useEffect(() => {
    const ctrl = new AbortController()
    let live = true
    setLoading(true)
    setError(false)
    savedApi.list(ctrl.signal).then((res: any) => {
      if (!live || ctrl.signal.aborted) return
      if (res?.success && Array.isArray(res.data)) setItems(res.data)
      else if (!res?.success) setError(true)
    }).catch((e) => {
      if (!live || ctrl.signal.aborted || isCancel(e)) return
      setError(true)
    }).finally(() => {
      if (live && !ctrl.signal.aborted) setLoading(false)
    })
    return () => { live = false; ctrl.abort() }
  }, [retryTick])

  const titleOf = (cid: number) =>
    (conversations || []).find((c: any) => c.id === cid)?.title || 'Chat'

  const counts = useMemo(() => ({
    all: items.length,
    text: items.filter((it) => tabOf(it) === 'text').length,
    media: items.filter((it) => tabOf(it) === 'media').length,
    links: items.filter((it) => tabOf(it) === 'links').length,
  }), [items])
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((it) => {
      if (tab !== 'all' && tabOf(it) !== tab) return false
      if (!q) return true
      return `${bodyOf(it)} ${it.sender_display_name || ''} ${it.sender_username || ''} ${titleOf(it.conversation_id)}`
        .toLowerCase()
        .includes(q)
    })
    // titleOf reads the conversations prop; re-filter when it changes too.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, query, conversations, tab])

  const handleUnsave = async (mid: number) => {
    if (unsaving.has(mid)) return
    setUnsaving((prev) => new Set(prev).add(mid))
    try {
      const res = await savedApi.unsave(mid)
      if (res && res.success === false) throw new Error('unsave failed')
    } catch {
      toast('Could not remove it. Try again.', 'error')
      setUnsaving((prev) => { const next = new Set(prev); next.delete(mid); return next })
      return
    }
    setItems((prev) => prev.filter((i) => i.message_id !== mid))
    setUnsaving((prev) => { const next = new Set(prev); next.delete(mid); return next })
    try { onUnsave?.(mid) } catch {}
    toast('Removed from saved', 'success')
  }

  return (
    <div className="kz32-panel" role="dialog" aria-label="Saved messages">
      <div className="kz32-header">
        <div className="kz32-heading">
          <h2 className="kz32-title">
            <Bookmark aria-hidden="true" /> Saved Messages
            {items.length > 0 && <span className="kz32-count">{items.length}</span>}
          </h2>
          <p className="kz32-subtitle">Bookmarks you kept, newest first</p>
        </div>
        <button onClick={onClose} aria-label="Close saved messages" className="kz32-icon-btn">
          <X aria-hidden="true" />
        </button>
      </div>

      <div className="kz34-toolbar">
        <div className="kz32-search">
          <Search aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search saved messages"
            aria-label="Search saved messages"
            type="text"
            inputMode="search"
            autoComplete="off"
          />
          {query && (
            <button type="button" aria-label="Clear saved search" onClick={() => setQuery('')} className="kz342-search-clear">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="kz32-chips" role="group" aria-label="Filter saved messages">
          {([['all', 'All'], ['text', 'Text'], ['media', 'Media'], ['links', 'Links']] as [SavedTab, string][]).map(([key, label]) => (
            <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)} className="kz32-chip">
              {label}<span className="kz34-chip-count">{loading ? '…' : counts[key]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="kz32-scroll">
        {loading ? (
          <div aria-label="Loading saved messages" aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="kz32-skeleton" />
            ))}
          </div>
        ) : error ? (
          <div className="kz32-empty">
            <BookmarkX aria-hidden="true" />
            <p className="kz32-empty-title">Could not load saved messages</p>
            <p>Check your connection and try again.</p>
            <button onClick={() => setRetryTick((n) => n + 1)} className="kz32-cta is-inline">
              Retry
            </button>
          </div>
        ) : items.length === 0 && !query && tab === 'all' ? (
          <div className="kz32-empty">
            <Bookmark aria-hidden="true" />
            <p className="kz32-empty-title">No saved messages yet</p>
            <p>Tap bookmark on any message to save it. It will land here.</p>
          </div>
        ) : visible.length === 0 ? (
          <div className="kz32-empty">
            <Search aria-hidden="true" />
            <p className="kz32-empty-title">Nothing matches</p>
            <p>{query.trim() ? `No saved message matches “${query.trim()}”.` : `No ${tab} saved yet.`}</p>
            <button className="kz32-ghost" onClick={() => { setQuery(''); setTab('all') }}>
              Show all saved
            </button>
          </div>
        ) : (
          visible.map((it) => (
            <div key={it.id} className="kz32-card" style={{ display: 'flex', gap: 8, padding: 12, alignItems: 'flex-start' }}>
              <button
                disabled={!!it.is_deleted}
                onClick={() => onJump(it.conversation_id, it.message_id)}
                aria-label={`Open saved message from ${it.sender_display_name || it.sender_username || 'unknown'} in ${titleOf(it.conversation_id)}`}
                style={{ flex: 1, textAlign: 'left', minWidth: 0, minHeight: 44, color: 'inherit', cursor: 'pointer' }}
              >
                <span className="truncate" style={{ display: 'block', fontSize: 12, color: 'var(--text-tertiary)' }}>
                  <span className="kz32-gold">{it.sender_display_name || it.sender_username || 'Unknown'}</span>
                  {' in '}{titleOf(it.conversation_id)}
                  {it.created_at ? ` • ${formatTime(it.created_at)}` : ''}
                </span>
                <span
                  className="line-clamp-2"
                  style={{ display: '-webkit-box', fontSize: 14, lineHeight: 1.45, marginTop: 3, overflowWrap: 'anywhere' }}
                >
                  {bodyOf(it)}
                </span>
                {it.saved_at && (
                  <span className="kz32-meta" style={{ display: 'block', marginTop: 4 }}>
                    Saved {formatTime(it.saved_at)}{it.is_deleted ? ' · Original message deleted' : ' · Tap to jump to message'}
                  </span>
                )}
              </button>
              <button
                onClick={() => setUnsaveTarget(it)}
                disabled={unsaving.has(it.message_id)}
                aria-label={`Remove saved message from ${it.sender_display_name || it.sender_username || 'unknown'}`}
                className="kz32-icon-btn is-danger"
              >
                <BookmarkX aria-hidden="true" />
              </button>
            </div>
          ))
        )}
      </div>
      {unsaveTarget && (
        <ConfirmDialog
          title="Remove from saved?"
          body={`The saved message from ${unsaveTarget.sender_display_name || unsaveTarget.sender_username || 'unknown'} in ${titleOf(unsaveTarget.conversation_id)} will be removed from your saved list. The message itself stays in the chat.`}
          confirmLabel="Remove"
          busy={unsaving.has(unsaveTarget.message_id)}
          onCancel={() => setUnsaveTarget(null)}
          onConfirm={() => { const it = unsaveTarget; setUnsaveTarget(null); void handleUnsave(it.message_id) }}
        />
      )}
    </div>
  )
}
