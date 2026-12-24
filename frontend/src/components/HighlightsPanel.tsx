import { useEffect, useState } from 'react'
import { Star, Trash2, X, Plus, Play, Search, Image as ImageIcon } from 'lucide-react'
import './phase32-panels.css'
import './phase34-panels.css'
import { statusApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { useToastStore } from '../store/toast'
import { ConfirmDialog } from './ConfirmDialog'
import { PanelHeader, CloseButton } from './PanelHeader'
import { useEscapeKey } from '../hooks/useDismiss'

function isCancel(err: any): boolean {
  return !!err && (err.code === 'ERR_CANCELED' || err.name === 'CanceledError' || err.name === 'AbortError')
}

/**
 * Highlights manager (PE-2D, PATH B). Status Highlights are Instagram-style
 * permanent collections of the user's own statuses: backend
 * (`api/highlights.py`) + client (`statusApi.highlights`) fully existed,
 * zero UI consumed them. This panel exposes exactly that contract —
 * list/create/delete highlights, add/remove items, view items in the
 * existing StatusViewer. No message involvement: highlight items reference
 * Status rows, so there is no conversation to open and no message to jump
 * to; item taps reuse the existing status-viewer flow.
 */
export function HighlightsPanel({ onClose, onViewer }: {
  onClose: () => void
  onViewer: (statuses: any[], idx: number) => void
}) {
  const [items, setItems] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const [expanded, setExpanded] = useState<number | null>(null)
  const [newTitle, setNewTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const [myStatuses, setMyStatuses] = useState<any[] | null>(null)
  const [addingTo, setAddingTo] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [adderError, setAdderError] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<any | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'with' | 'empty'>('all')
  const [removing, setRemoving] = useState<Set<string>>(new Set())
  const [removeTarget, setRemoveTarget] = useState<{ hid: number; sid: number; title: string } | null>(null)
  useEscapeKey(() => {
    if (addingTo != null) setAddingTo(null)
    else if (expanded != null) setExpanded(null)
    else setQuery('')
  }, addingTo != null || expanded != null || !!query)
  const toast = useToastStore((s) => s.push)
  const user = useAuthStore((s) => s.user)

  useEffect(() => {
    const ctrl = new AbortController()
    let live = true
    setLoading(true)
    setError(false)
    statusApi.highlights.list(ctrl.signal).then((res: any) => {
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

  const refresh = async () => {
    try {
      const res = await statusApi.highlights.list()
      if (res?.success && Array.isArray(res.data)) {
        setItems(res.data)
        setError(false)
        return res.data
      }
    } catch {}
    // Honest stale-list signal: show the error state instead of pretending
    // the pre-action list is current.
    setError(true)
    return null
  }

  const handleCreate = async () => {
    const title = newTitle.trim()
    if (!title || creating) return
    setCreating(true)
    try {
      const res = await statusApi.highlights.create(title)
      if (res?.success) {
        setNewTitle('')
        const data = await refresh()
        if (data) toast('Highlight created', 'success')
        else toast('Highlight created, but the list could not refresh.', 'error')
      } else {
        toast('Could not create it. Try again.', 'error')
      }
    } catch {
      toast('Could not create it. Try again.', 'error')
    }
    setCreating(false)
  }

  const handleDelete = (h: any) => setDeleteTarget(h)

  const doDelete = async (hid: number) => {
    try {
      const res = await statusApi.highlights.delete(hid)
      if (res && res.success === false) throw new Error('delete failed')
    } catch {
      toast('Could not delete it. Try again.', 'error')
      return
    }
    if (expanded === hid) setExpanded(null)
    const data = await refresh()
    if (data) toast('Highlight deleted', 'success')
    else toast('Highlight deleted, but the list could not refresh.', 'error')
  }

  const openAdder = async (hid: number) => {
    if (addingTo === hid) { setAddingTo(null); return }
    setAddingTo(hid)
    if (myStatuses) return
    await loadMyStatuses()
  }

  const loadMyStatuses = async () => {
    setAdderError(false)
    try {
      const m = await statusApi.my()
      if (m?.success) setMyStatuses(Array.isArray(m.data) ? m.data : [])
      else setAdderError(true)
    } catch {
      setAdderError(true)
    }
  }

  const handleAddItem = async (hid: number, sid: number) => {
    if (busy) return
    setBusy(true)
    try {
      const res = await statusApi.highlights.addItem(hid, sid)
      if (res?.success) {
        const data = await refresh()
        if (data) toast('Added to highlight', 'success')
        else toast('Added, but the list could not refresh.', 'error')
      } else {
        toast('Could not add it. Try again.', 'error')
      }
    } catch {
      toast('Could not add it. Try again.', 'error')
    }
    setBusy(false)
  }

  const handleRemoveItem = async (hid: number, sid: number) => {
    const key = `${hid}:${sid}`
    if (removing.has(key)) return
    setRemoving((prev) => new Set(prev).add(key))
    try {
      const res = await statusApi.highlights.removeItem(hid, sid)
      if (res?.success) {
        const data = await refresh()
        if (data) toast('Removed from highlight', 'success')
        else toast('Removed, but the list could not refresh.', 'error')
      } else {
        toast('Could not remove it. Try again.', 'error')
      }
    } catch {
      toast('Could not remove it. Try again.', 'error')
    } finally {
      setRemoving((prev) => { const next = new Set(prev); next.delete(key); return next })
    }
  }

  // Highlight item dicts carry no viewer fields (no display_name/avatar);
  // enrich from the signed-in user (items are always one's own statuses —
  // the backend enforces status ownership on add) so StatusViewer never
  // sees an undefined display_name.
  const viewable = (statuses: any[]) =>
    statuses.map((s: any) => ({
      ...s,
      display_name: s.display_name || user?.display_name || user?.username || 'You',
      avatar_url: s.avatar_url || user?.avatar_url || null,
      is_own: true,
    }))

  const q = query.trim().toLowerCase()
  const itemCount = (h: any) => h.status_count ?? (h.statuses || []).length
  const filterCounts = {
    all: items.length,
    with: items.filter((h: any) => itemCount(h) > 0).length,
    empty: items.filter((h: any) => itemCount(h) === 0).length,
  }
  const visible = items.filter((h: any) => {
    if (filter === 'with' && itemCount(h) === 0) return false
    if (filter === 'empty' && itemCount(h) > 0) return false
    if (!q) return true
    return `${h.title || ''} ${(h.statuses || []).map((s: any) => s.content || s.caption || '').join(' ')}`
      .toLowerCase()
      .includes(q)
  })
  // Backend cover can be a text status's content, not a URL — only
  // render it as an image when it actually looks like one.
  const coverUrl = (h: any) =>
    typeof h.cover === 'string' && /^(https?:\/\/|\/)/.test(h.cover) ? h.cover : null

  return (
    <div className="kz32-panel" role="dialog" aria-label="Highlights">
      <PanelHeader
        heading="h2"
        title="Highlights"
        description="Statuses you keep beyond 24 hours"
        meta={items.length > 0 ? <span className="kz32-count">{items.length}</span> : undefined}
        actions={<CloseButton label="Close highlights" onClick={onClose} />}
      />
      <div className="kz34-toolbar">
        <div className="kz32-search">
          <Search aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search highlights"
            aria-label="Search highlights"
            type="text"
            inputMode="search"
            autoComplete="off"
          />
          {query && (
            <button type="button" aria-label="Clear highlight search" onClick={() => setQuery('')} className="kz342-search-clear">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="kz32-chips" role="group" aria-label="Filter highlights">
          {([['all', 'All'], ['with', 'With items'], ['empty', 'Empty']] as const).map(([key, label]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)} className="kz32-chip">
              {label}<span className="kz34-chip-count">{loading ? '…' : filterCounts[key]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="kz32-scroll">
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleCreate() }}
            placeholder="New highlight title"
            aria-label="New highlight title"
            maxLength={50}
            className="kz32-input" style={{ flex: 1, minWidth: 0 }}
          />
          <button
            onClick={() => void handleCreate()}
            disabled={!newTitle.trim() || creating}
            aria-label="Create highlight"
            className="kz32-cta is-inline" style={{ minHeight: 48 }}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            New
          </button>
        </div>


        <p className="kz34-field-help">Name a highlight, create it, then add your statuses — they stay saved beyond 24 hours.</p>
        {loading ? (
          <div aria-label="Loading highlights" aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[0, 1, 2].map((i) => (
              <div key={i} className="kz32-skeleton" />
            ))}
          </div>
        ) : error ? (
          <div className="kz32-empty">
            <Star aria-hidden="true" />
            <p className="kz32-empty-title">Could not load highlights</p>
            <p>Check your connection and try again.</p>
            <button onClick={() => setRetryTick((n) => n + 1)} className="kz32-cta is-inline">
              Retry
            </button>
          </div>
        ) : items.length === 0 && !query ? (
          <div className="kz32-empty">
            <Star aria-hidden="true" />
            <p className="kz32-empty-title">No highlights yet</p>
            <p>Create one above, then add your statuses to keep them forever.</p>
          </div>
        ) : visible.length === 0 ? (
          <div className="kz32-empty">
            <Search aria-hidden="true" />
            <p className="kz32-empty-title">Nothing matches</p>
            <p>{query.trim() ? `No highlight matches “${query.trim()}”.` : filter === 'with' ? 'No highlights with items yet.' : 'No empty highlights.'}</p>
            <button className="kz32-ghost" onClick={() => { setQuery(''); setFilter('all') }}>
              Show all highlights
            </button>
          </div>
        ) : (
          visible.map((h: any) => {
            const isOpen = expanded === h.id
            const inIds = new Set((h.statuses || []).map((s: any) => s.id))
            return (
              <div key={h.id} className="kz32-card" style={{ padding: 0, overflow: "hidden" }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 12 }}>
                  <button
                    onClick={() => setExpanded(isOpen ? null : h.id)}
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? 'Collapse' : 'Expand'} highlight ${h.title}`}
                    style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left', minWidth: 0, minHeight: 44, color: 'inherit', cursor: 'pointer' }}
                  >
                    <span className="kz32-icon-tile is-round" aria-hidden="true">
                      {coverUrl(h) ? <img src={coverUrl(h)} alt="" loading="lazy" /> : <Star aria-hidden="true" />}
                    </span>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span className="truncate" style={{ display: 'block', fontSize: 14, fontWeight: 700 }}>{h.title}</span>
                      <span className="kz32-meta" style={{ display: 'block', marginTop: 1 }}>
                        {h.status_count ?? (h.statuses || []).length} item{((h.status_count ?? (h.statuses || []).length) === 1) ? '' : 's'}
                      </span>
                    </span>
                  </button>
                  {(h.statuses || []).length > 0 && (
                    <button
                      onClick={() => onViewer(viewable(h.statuses), 0)}
                      aria-label={`View highlight ${h.title}`}
                      className="kz32-icon-btn"
                    >
                      <Play aria-hidden="true" />
                    </button>
                  )}
                  <button
                    onClick={() => handleDelete(h)}
                    aria-label={`Delete highlight ${h.title}`}
                    className="kz32-icon-btn is-danger"
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
                {isOpen && (
                  <div style={{ padding: '10px 12px 12px', display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--kz-card-border, rgba(255,255,255,.1))' }}>
                    {(h.statuses || []).length === 0 ? (
                      <p className="kz32-meta" style={{ padding: '4px 0' }}>Nothing here yet — add a status below.</p>
                    ) : (
                      (h.statuses || []).map((s: any, i: number) => (
                        <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: 8, borderRadius: 16, background: 'var(--kz-tile, rgba(255,255,255,.055))', border: '1px solid var(--kz-card-border, rgba(255,255,255,.1))' }}>
                          <button
                            onClick={() => onViewer(viewable(h.statuses), i)}
                            aria-label={`View highlight item ${i + 1} in ${h.title}`}
                            style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', minWidth: 0, minHeight: 44, color: 'inherit', cursor: 'pointer' }}
                          >
                            <span className="kz32-icon-tile" style={{ width: 38, height: 38, flexBasis: 38 }} aria-hidden="true">
                              {s.media_url ? <img src={s.media_url} alt="" loading="lazy" /> : <ImageIcon aria-hidden="true" />}
                            </span>
                            <span className="truncate" style={{ flex: 1, minWidth: 0, fontSize: 12.5 }}>
                              {s.media_type === 'text' ? (s.content || '').slice(0, 80) : (s.content || s.caption || s.media_type || 'Status')}
                            </span>
                          </button>
                          <button
                            onClick={() => setRemoveTarget({ hid: h.id, sid: s.id, title: h.title })}
                            disabled={removing.has(`${h.id}:${s.id}`)}
                            aria-label={`Remove item from highlight ${h.title}`}
                            className="kz32-icon-btn is-danger"
                          >
                            <X aria-hidden="true" />
                          </button>
                        </div>
                      ))
                    )}
                    <button
                      onClick={() => void openAdder(h.id)}
                      aria-expanded={addingTo === h.id}
                      aria-label={`Add a status to highlight ${h.title}`}
                      className="kz32-ghost" style={{ width: '100%' }}
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                      Add from my statuses
                    </button>
                    {addingTo === h.id && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 224, overflowY: 'auto', overscrollBehavior: 'contain' }}>
                        {adderError ? (
                          <div className="py-1" role="alert">
                            <p role="alert" className="kz32-alert">Could not load your statuses.</p>
                            <button onClick={() => void loadMyStatuses()} className="kz32-ghost" style={{ marginTop: 8 }}>Retry</button>
                          </div>
                        ) : myStatuses === null ? (
                          <p className="kz32-meta" style={{ padding: '4px 0' }}>Loading…</p>
                        ) : myStatuses.length === 0 ? (
                          <p className="kz32-meta" style={{ padding: '4px 0' }}>No statuses to add — post one first.</p>
                        ) : (
                          myStatuses.map((s: any) => (
                            <button
                              key={s.id}
                              disabled={inIds.has(s.id) || busy}
                              onClick={() => void handleAddItem(h.id, s.id)}
                              className="truncate" style={{ width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 12, fontSize: 12.5, minHeight: 44, color: 'inherit', cursor: 'pointer', opacity: inIds.has(s.id) || busy ? 0.4 : 1 }}
                            >
                              {inIds.has(s.id) ? '✓ ' : ''}
                              {(s.content || s.caption || s.media_type || 'Status').slice(0, 80)}
                            </button>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
      {removeTarget && (
        <ConfirmDialog
          title="Remove from highlight?"
          body={`This status will be removed from "${removeTarget.title}". The status itself stays.`}
          confirmLabel="Remove"
          onCancel={() => setRemoveTarget(null)}
          onConfirm={() => { const t = removeTarget; setRemoveTarget(null); void handleRemoveItem(t.hid, t.sid) }}
        />
      )}
      {deleteTarget && (
        <ConfirmDialog
          title="Delete this highlight?"
          body={`"${deleteTarget.title}" and its saved statuses list will be removed. Your statuses themselves stay.`}
          confirmLabel="Delete"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => { const h = deleteTarget; setDeleteTarget(null); void doDelete(h.id) }}
        />
      )}
    </div>
  )
}
