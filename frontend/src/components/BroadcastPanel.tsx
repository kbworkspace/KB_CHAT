import { useEffect, useState } from 'react'
import { Megaphone, Pencil, Plus, Search, Send, Trash2, X, Users, Check, CheckCheck, MessageCircle } from 'lucide-react'
import './phase32-panels.css'
import './phase34-panels.css'
import { broadcastApi, msgApi } from '../services/api'
import { ConfirmDialog } from './ConfirmDialog'
import { useEscapeKey } from '../hooks/useDismiss'

function isCancel(err: any): boolean {
  return !!err && (err.code === 'ERR_CANCELED' || err.name === 'CanceledError' || err.name === 'AbortError')
}

/**
 * Broadcast lists, PE-2E pass + PE-2G membership (WhatsApp-style: one
 * message fanned out as individual 1-1 chats; recipients never see each
 * other). Real contract (`api/broadcasts.py` + `services/broadcasts.py`):
 * list / create / delete / send / members / add-member / remove-member.
 * All lists shown are owner-scoped server-side, so the members section
 * needs no additional visibility gating.
 *
 * PE-2I delivery: the send response carries persisted per-recipient message
 * identities (`sent: [{user_id, conversation_id, message_id}]`). The panel
 * keeps the JUST-COMPLETED send in memory (never persisted, never history)
 * and resolves each message through the existing sender-only receipts
 * endpoint into truthful Sent/Delivered/Read labels — the exact server
 * tick semantics. Skipped recipients (blocked/deleted/self) are not shown:
 * there is no truthful per-recipient record for them.
 */
function parseUsernames(raw: string): string[] {
  const seen = new Set<string>()
  return raw.split(/[\s,]+/)
    .map((u) => u.replace(/^@/, '').trim())
    .filter((u) => {
      const key = u.toLowerCase()
      if (!u || seen.has(key)) return false
      seen.add(key)
      return true
    })
}

export function BroadcastPanel({ onClose, onOpenChat }: {
  onClose: () => void
  onOpenChat?: (cid: number) => void
}) {
  const [lists, setLists] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const [name, setName] = useState('')
  const [usernames, setUsernames] = useState('')
  const [creating, setCreating] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [msgKind, setMsgKind] = useState<'ok' | 'error'>('ok')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'with' | 'empty'>('all')
  // Phase 32 rename (PATCH /api/broadcasts/{id}, owner-scoped).
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editName, setEditName] = useState('')
  const [renaming, setRenaming] = useState(false)
  const say = (text: string, kind: 'ok' | 'error' = 'ok') => { setMsg(text); setMsgKind(kind) }
  // PE-2G membership: per-list expand + member cache + add inputs.
  const [expanded, setExpanded] = useState<Record<number, boolean>>({})
  const [members, setMembers] = useState<Record<number, { loading: boolean; error: boolean; items: any[] }>>({})
  const [addName, setAddName] = useState<Record<number, string>>({})
  const [addingId, setAddingId] = useState<number | null>(null)
  // PE-2I: last completed send only (in-memory, never history).
  const [lastSend, setLastSend] = useState<null | {
    listId: number; listName: string; at: number;
    entries: { user_id: number; conversation_id: number; message_id: number }[]
  }>(null)
  const [showDelivery, setShowDelivery] = useState(false)
  const [confirmAction, setConfirmAction] = useState<
    | { kind: 'list'; id: number; name: string }
    | { kind: 'member'; id: number; userId: number; username: string }
    | { kind: 'send'; id: number; name: string; count: number; content: string }
    | null
  >(null)
  const [delivery, setDelivery] = useState<null | {
    loading: boolean; error: boolean;
    rows: { user_id: number; conversation_id: number; message_id: number; name: string; status: 'Sent' | 'Delivered' | 'Read' }[]
  }>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    let live = true
    setLoading(true)
    setLoadError(false)
    broadcastApi
      .list(ctrl.signal)
      .then((r: any) => {
        if (!live || ctrl.signal.aborted) return
        if (r?.success) setLists(r.data || [])
        else setLoadError(true)
      })
      .catch((e: any) => {
        if (!live || ctrl.signal.aborted || isCancel(e)) return
        setLoadError(true)
      })
      .finally(() => {
        if (live && !ctrl.signal.aborted) setLoading(false)
      })
    return () => { live = false; ctrl.abort() }
  }, [retryTick])

  const create = async () => {
    if (!name.trim()) return say('Name your list first', 'error')
    const member_usernames = parseUsernames(usernames)
    if (member_usernames.length === 0) return say('Add at least one @username', 'error')
    setCreating(true)
    try {
      const r = await broadcastApi.create({ name: name.trim(), member_usernames })
      if (r?.success) {
        setLists((l) => [r.data, ...l])
        setQuery('')
        setName('')
        setUsernames('')
        setShowCreate(false)
        const added = r.data?.member_count ?? (r.data?.member_ids || []).length
        say(
          added < member_usernames.length
            ? `Broadcast list created with ${added} of ${member_usernames.length} people — some usernames were not found`
            : 'Broadcast list created',
        )
      } else say(r?.message || 'Failed', 'error')
    } catch (e: any) {
      say(e.response?.data?.message || e.response?.data?.detail || 'Failed', 'error')
    } finally {
      setCreating(false)
    }
  }

  const remove = (id: number, listName: string) => setConfirmAction({ kind: 'list', id, name: listName })

  const doRemove = async (id: number) => {
    try {
      const r = await broadcastApi.remove(id)
      if (r && r.success === false) throw new Error(r.message || 'Failed')
      setLists((l) => l.filter((x) => x.id !== id))
      if (editingId === id) setEditingId(null)
      if (lastSend?.listId === id) { setLastSend(null); setDelivery(null); setShowDelivery(false) }
      say('Broadcast list deleted')
    } catch (e: any) {
      say(e.response?.data?.message || e.response?.data?.detail || e.message || 'Failed', 'error')
    }
  }

  // Phase 32: sending fans out irreversibly to every member, so it is
  // confirmed first, naming the list and its real recipient count.
  const send = (id: number, listName: string, count: number) => {
    const content = (drafts[id] || '').trim()
    if (!content || sendingId || count === 0) return
    setConfirmAction({ kind: 'send', id, name: listName, count, content })
  }

  const doSend = async (id: number, listName: string, content: string) => {
    if (sendingId) return
    setSendingId(id)
    try {
      const r = await broadcastApi.send(id, content)
      if (r?.success) {
        setDrafts((d) => ({ ...d, [id]: '' }))
        say(`Sent to ${r.data?.sent_to?.length ?? 0} chats`)
        const entries = Array.isArray(r.data?.sent) ? r.data.sent : []
        if (entries.length > 0) {
          setLastSend({ listId: id, listName, at: Date.now(), entries })
          setShowDelivery(false)
          setDelivery(null)
        } else {
          setLastSend(null)
          setDelivery(null)
        }
      } else say(r?.message || 'Failed', 'error')
    } catch (e: any) {
      say(e.response?.data?.message || e.response?.data?.detail || 'Failed', 'error')
    } finally {
      setSendingId(null)
    }
  }

  const rename = async (id: number) => {
    const next = editName.trim()
    if (!next || renaming) return
    setRenaming(true)
    try {
      const r = await broadcastApi.rename(id, next)
      if (r?.success && r.data) {
        setLists((l) => l.map((x) => (x.id === id ? r.data : x)))
        setEditingId(null)
        setQuery('') // renamed list must not vanish under an old-name search
        say('Broadcast list renamed')
      } else say(r?.message || 'Could not rename it. Try again.', 'error')
    } catch (e: any) {
      say(e.response?.data?.detail || e.response?.data?.message || 'Could not rename it. Try again.', 'error')
    } finally {
      setRenaming(false)
    }
  }

  const loadDelivery = async () => {
    if (!lastSend || delivery?.loading) return
    setDelivery({ loading: true, error: false, rows: delivery?.rows || [] })
    try {
      const rows = await Promise.all(lastSend.entries.map(async (s) => {
        const r = await msgApi.receipts(s.message_id)
        const d = r?.data || { read: [], delivered: [], sent: [] }
        const hit = [...(d.read || []), ...(d.delivered || []), ...(d.sent || [])]
          .find((e: any) => e.user_id === s.user_id)
        const status: 'Sent' | 'Delivered' | 'Read' =
          (d.read || []).some((e: any) => e.user_id === s.user_id) ? 'Read'
          : (d.delivered || []).some((e: any) => e.user_id === s.user_id) ? 'Delivered'
          : 'Sent'
        const name = hit?.display_name || hit?.username || 'Unknown'
        return { ...s, name, status }
      }))
      setDelivery({ loading: false, error: false, rows })
    } catch {
      setDelivery({ loading: false, error: true, rows: [] })
    }
  }

  const toggleMembersRefresh = async (id: number) => {
    setMembers((m) => ({ ...m, [id]: { loading: true, error: false, items: [] } }))
    try {
      const r = await broadcastApi.members(id)
      if (r?.success) {
        setMembers((m) => ({ ...m, [id]: { loading: false, error: false, items: r.data?.members || [] } }))
      } else {
        setMembers((m) => ({ ...m, [id]: { loading: false, error: true, items: [] } }))
      }
    } catch (e: any) {
      if (isCancel(e)) return
      setMembers((m) => ({ ...m, [id]: { loading: false, error: true, items: [] } }))
    }
  }

  const toggleMembers = async (id: number) => {
    const open = !expanded[id]
    setExpanded((e) => ({ ...e, [id]: open }))
    if (!open || members[id]?.items) return
    await toggleMembersRefresh(id)
  }

  const addMember = async (id: number) => {
    const username = (addName[id] || '').trim().replace(/^@/, '')
    if (!username || addingId) return
    setAddingId(id)
    try {
      const r = await broadcastApi.addMember(id, { username })
      if (r?.success) {
        setLists((l) => l.map((x) => (x.id === id ? r.data : x)))
        setAddName((a) => ({ ...a, [id]: '' }))
        say(r?.message || 'Added to list')
        if (expanded[id]) await toggleMembersRefresh(id)
        else setMembers((m) => ({ ...m, [id]: undefined as any }))
      } else {
        say(r?.message || 'Failed', 'error')
      }
    } catch (e: any) {
      say(e.response?.data?.detail || e.response?.data?.message || 'Failed', 'error')
    } finally {
      setAddingId(null)
    }
  }

  const removeMember = (id: number, userId: number, username: string) =>
    setConfirmAction({ kind: 'member', id, userId, username })

  const doRemoveMember = async (id: number, userId: number) => {
    try {
      const r = await broadcastApi.removeMember(id, userId)
      if (r?.success) {
        setLists((l) => l.map((x) => (x.id === id ? r.data : x)))
        setMembers((m) => {
          const cur = m[id]
          if (!cur) return m
          return { ...m, [id]: { ...cur, items: cur.items.filter((u: any) => u.id !== userId) } }
        })
        say(r?.message || 'Removed from list')
      } else {
        say(r?.message || 'Failed', 'error')
      }
    } catch (e: any) {
      say(e.response?.data?.detail || e.response?.data?.message || 'Failed', 'error')
    }
  }

  const anyExpanded = Object.values(expanded).some(Boolean)
  useEscapeKey(() => {
    if (editingId != null) setEditingId(null)
    else if (showCreate) setShowCreate(false)
    else if (anyExpanded) setExpanded({})
    else setQuery('')
  }, editingId != null || showCreate || anyExpanded || !!query)
  const createMembers = parseUsernames(usernames)
  const q = query.trim().toLowerCase()
  const memberCount = (l: any) => l.member_count ?? (l.member_ids || []).length
  const filterCounts = {
    all: lists.length,
    with: lists.filter((l) => memberCount(l) > 0).length,
    empty: lists.filter((l) => memberCount(l) === 0).length,
  }
  const visibleLists = lists.filter((l) => {
    if (filter === 'with' && memberCount(l) === 0) return false
    if (filter === 'empty' && memberCount(l) > 0) return false
    return !q || String(l.name || '').toLowerCase().includes(q)
  })

  return (
    <div className="kz32-panel" role="dialog" aria-label="Broadcast lists">
      <div className="kz32-header">
        <div className="kz32-heading">
          <h2 className="kz32-title">
            <Megaphone aria-hidden="true" /> Broadcast lists
            {lists.length > 0 && <span className="kz32-count">{lists.length}</span>}
          </h2>
          <p className="kz32-subtitle">One message, private 1-1 chats</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            onClick={() => setShowCreate((v) => !v)}
            aria-expanded={showCreate}
            aria-label="New broadcast list"
            className="kz32-icon-btn"
          >
            <Plus aria-hidden="true" />
          </button>
          <button
            onClick={onClose}
            aria-label="Close broadcast lists"
            className="kz32-icon-btn"
          >
            <X aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="kz34-toolbar">
        <div className="kz32-search">
          <Search aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search broadcast lists"
            aria-label="Search broadcast lists"
            type="text"
            inputMode="search"
            autoComplete="off"
          />
          {query && (
            <button type="button" aria-label="Clear broadcast search" onClick={() => setQuery('')} className="kz342-search-clear">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="kz32-chips" role="group" aria-label="Filter broadcast lists">
          {([['all', 'All'], ['with', 'With members'], ['empty', 'Empty']] as const).map(([key, label]) => (
            <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)} className="kz32-chip">
              {label}<span className="kz34-chip-count">{loading ? '…' : filterCounts[key]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="kz32-scroll">
        {showCreate && (
          <div className="kz32-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label htmlFor="broadcast-name" className="kz34-field-label">List name</label>
            <input
              id="broadcast-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void create() }}
              placeholder="List name (e.g. Family)"
              maxLength={100}
              className="kz32-input"
            />
            <label htmlFor="broadcast-members" className="kz34-field-label">People (@usernames)</label>
            <input
              id="broadcast-members"
              value={usernames}
              onChange={(e) => setUsernames(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void create() }}
              placeholder="@usernames, comma separated"
              className="kz32-input"
            />
            <p className="kz34-field-help">
              Separate usernames with commas or spaces. Each person gets your broadcast as a private 1-1 chat — recipients never see each other.
              {createMembers.length > 0 ? ` ${createMembers.length} ${createMembers.length === 1 ? 'person' : 'people'} will be added.` : ''}
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={create} disabled={creating || !name.trim() || createMembers.length === 0} className="kz32-cta" style={{ flex: 1 }}>
                {creating ? 'Creating…' : 'Create list'}
              </button>
              <button onClick={() => setShowCreate(false)} className="kz32-ghost">Cancel</button>
            </div>
          </div>
        )}
        {msg && (
          <p role={msgKind === 'error' ? 'alert' : 'status'} className={msgKind === 'error' ? 'kz32-alert' : 'kz32-note'} style={{ textAlign: 'center' }}>
            {msg}
          </p>
        )}
        {lastSend && (
          <div className="kz32-card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button
              onClick={() => {
                const next = !showDelivery
                setShowDelivery(next)
                if (next && !delivery) void loadDelivery()
              }}
              aria-expanded={showDelivery}
              aria-label={`${showDelivery ? 'Hide' : 'Show'} delivery status for the last broadcast to ${lastSend.listName}`}
              style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', minHeight: 44, color: 'inherit', cursor: 'pointer' }}
            >
              <span className="kz32-icon-tile" style={{ width: 38, height: 38, flexBasis: 38 }} aria-hidden="true"><CheckCheck /></span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="truncate" style={{ display: 'block', fontSize: 13, fontWeight: 700 }}>
                  Delivery · {lastSend.listName} · {lastSend.entries.length} sent
                </span>
                <span className="kz32-meta" style={{ display: 'block' }}>Just now — statuses update as recipients arrive</span>
              </span>
            </button>
            {showDelivery && (
              <div style={{ borderTop: '1px solid var(--kz-card-border, rgba(255,255,255,.1))', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                {!delivery || delivery.loading ? (
                  <p className="kz32-meta" aria-label="Loading delivery status">Loading…</p>
                ) : delivery.error ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <p className="kz32-meta" style={{ flex: 1 }}>Couldn&apos;t load statuses.</p>
                    <button onClick={() => void loadDelivery()} className="kz32-ghost">
                      Retry
                    </button>
                  </div>
                ) : (
                  <>
                    {delivery.rows.map((row) => (
                      <div key={row.user_id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="truncate" style={{ flex: 1, minWidth: 0, fontSize: 13 }}>{row.name}</span>
                        <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, color: 'var(--text-tertiary)', flexShrink: 0 }} aria-label={`${row.name}: ${row.status}`}>
                          {row.status === 'Read' ? <CheckCheck className="w-3.5 h-3.5 text-sky-500" aria-hidden="true" />
                            : row.status === 'Delivered' ? <CheckCheck className="w-3.5 h-3.5" aria-hidden="true" />
                            : <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                          {row.status}
                        </span>
                        {onOpenChat && (
                          <button
                            onClick={() => onOpenChat(row.conversation_id)}
                            aria-label={`Open chat with ${row.name}`}
                            className="kz32-icon-btn"
                          >
                            <MessageCircle aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    ))}
                    <button
                      onClick={() => void loadDelivery()}
                      className="kz32-ghost"
                      style={{ width: '100%' }}
                      aria-label="Refresh delivery status"
                    >
                      Refresh
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        )}
        {loading ? (
          <div aria-label="Loading broadcast lists" aria-busy="true" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {[0, 1].map((i) => (
              <div key={i} className="kz32-skeleton" style={{ height: 118 }} />
            ))}
          </div>
        ) : loadError ? (
          <div className="kz32-empty">
            <Megaphone aria-hidden="true" />
            <p className="kz32-empty-title">Couldn&apos;t load broadcast lists</p>
            <p>Check your connection and try again.</p>
            <button onClick={() => setRetryTick((n) => n + 1)} className="kz32-cta is-inline">
              Retry
            </button>
          </div>
        ) : visibleLists.length === 0 && (query.trim() || filter !== 'all') ? (
          // Phase 34.2: no-match wins over the generic empty state even
          // when there are 0 lists — searching an empty account must say
          // nothing matches, with a way back to all lists.
          <div className="kz32-empty">
            <Search aria-hidden="true" />
            <p className="kz32-empty-title">No lists match</p>
            <p>{query.trim()
              ? `No broadcast list matches “${query.trim()}”. Try a different name, or show all lists.`
              : filter === 'with'
                ? 'No lists with members yet. Add people to a list, or show all lists.'
                : 'No empty lists. Every list already has members.'}</p>
            <button className="kz32-ghost" onClick={() => { setQuery(''); setFilter('all') }}>
              Show all lists
            </button>
          </div>
        ) : lists.length === 0 && !showCreate ? (
          <div className="kz32-empty">
            <Megaphone aria-hidden="true" />
            <p className="kz32-empty-title">No broadcast lists yet</p>
            <p>Message many people at once — each gets it as a private 1-1 chat.</p>
            <button className="kz32-cta is-inline" onClick={() => setShowCreate(true)}>
              <Plus aria-hidden="true" /> New list
            </button>
          </div>
        ) : lists.length > 0 && visibleLists.length === 0 ? (
          <div className="kz32-empty">
            <Search aria-hidden="true" />
            <p className="kz32-empty-title">No lists match</p>
            <p>{query.trim()
              ? `No broadcast list matches “${query.trim()}”. Try a different name, or show all lists.`
              : filter === 'with'
                ? 'No lists with members yet. Add people to a list, or show all lists.'
                : 'No empty lists. Every list already has members.'}</p>
            <button className="kz32-ghost" onClick={() => { setQuery(''); setFilter('all') }}>
              Show all lists
            </button>
          </div>
        ) : (
          visibleLists.map((l) => (
            <div key={l.id} className="kz32-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'wrap' }}>
                <span className="kz32-icon-tile" aria-hidden="true"><Users /></span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="truncate" style={{ display: 'block', fontSize: 14.5, fontWeight: 750 }}>{l.name}</span>
                  <span className="kz32-meta" style={{ display: 'block' }}>
                    {l.member_count ?? (l.member_ids || []).length} recipient{(l.member_count ?? (l.member_ids || []).length) === 1 ? '' : 's'} · private 1-1 chats
                  </span>
                </span>
                <div style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                  <button
                    onClick={() => void toggleMembers(l.id)}
                    aria-expanded={!!expanded[l.id]}
                    aria-label={`${expanded[l.id] ? 'Hide' : 'Show'} members of ${l.name}`}
                    className="kz32-ghost" style={{ minHeight: 44, padding: '8px 12px', fontSize: 12 }}
                  >
                    {l.member_count ?? (l.member_ids || []).length} people
                  </button>
                  <button
                    onClick={() => { setEditingId(editingId === l.id ? null : l.id); setEditName(l.name) }}
                    aria-expanded={editingId === l.id}
                    aria-label={`Rename broadcast list ${l.name}`}
                    className="kz32-icon-btn"
                  >
                    <Pencil aria-hidden="true" />
                  </button>
                  <button
                    onClick={() => void remove(l.id, l.name)}
                    aria-label={`Delete broadcast list ${l.name}`}
                    className="kz32-icon-btn is-danger"
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </div>
              </div>
              {editingId === l.id && (
                <div style={{ display: 'flex', gap: 8 }}>
                  <label htmlFor={`broadcast-rename-${l.id}`} className="sr-only">Rename {l.name}</label>
                  <input
                    id={`broadcast-rename-${l.id}`}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void rename(l.id) }}
                    placeholder="List name"
                    maxLength={100}
                    autoFocus
                    className="kz32-input"
                    style={{ flex: 1, minWidth: 0 }}
                  />
                  <button
                    onClick={() => void rename(l.id)}
                    disabled={renaming || !editName.trim() || editName.trim() === l.name}
                    className="kz32-cta is-inline"
                    aria-label={`Save name for ${l.name}`}
                  >
                    {renaming ? 'Saving…' : 'Save'}
                  </button>
                  <button onClick={() => setEditingId(null)} className="kz32-ghost" aria-label={`Cancel renaming ${l.name}`}>
                    Cancel
                  </button>
                </div>
              )}
              {expanded[l.id] && (
                <div style={{ borderTop: '1px solid var(--kz-card-border, rgba(255,255,255,.1))', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {(() => {
                    const st = members[l.id]
                    if (!st || st.loading) {
                      return <p className="kz32-meta" aria-label="Loading members">Loading…</p>
                    }
                    if (st.error) {
                      return (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <p className="kz32-meta" style={{ flex: 1 }}>Couldn&apos;t load members.</p>
                          <button onClick={() => void toggleMembersRefresh(l.id)} className="kz32-ghost">
                            Retry
                          </button>
                        </div>
                      )
                    }
                    return (
                      <>
                        {st.items.length === 0 ? (
                          <p className="kz32-meta">No members — add one below.</p>
                        ) : (
                          st.items.map((u: any) => (
                            <div key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <span className="kz32-icon-tile is-round" style={{ width: 36, height: 36, flexBasis: 36, fontSize: 13 }} aria-hidden="true">
                                {u.avatar_url ? <img src={u.avatar_url} alt="" loading="lazy" /> : (u.display_name || u.username || '?')[0]?.toUpperCase()}
                              </span>
                              <span style={{ flex: 1, minWidth: 0 }}>
                                <span className="truncate" style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>{u.display_name || u.username}</span>
                                <span className="kz32-meta truncate" style={{ display: 'block' }}>@{u.username}</span>
                              </span>
                              <button
                                onClick={() => void removeMember(l.id, u.id, u.username)}
                                aria-label={`Remove @${u.username} from ${l.name}`}
                                className="kz32-icon-btn is-danger"
                              >
                                <X aria-hidden="true" />
                              </button>
                            </div>
                          ))
                        )}
                        <div style={{ display: 'flex', gap: 8 }}>
                          <label htmlFor={`broadcast-add-${l.id}`} className="sr-only">Add member to {l.name}</label>
                          <input
                            id={`broadcast-add-${l.id}`}
                            value={addName[l.id] || ''}
                            onChange={(e) => setAddName((a) => ({ ...a, [l.id]: e.target.value }))}
                            onKeyDown={(e) => { if (e.key === 'Enter') void addMember(l.id) }}
                            placeholder="@username to add"
                            className="kz32-input" style={{ flex: 1, minWidth: 0, minHeight: 44 }}
                          />
                          <button
                            onClick={() => void addMember(l.id)}
                            disabled={addingId === l.id || !(addName[l.id] || '').trim()}
                            className="kz32-ghost" style={{ flexShrink: 0 }}
                            aria-label={`Add member to ${l.name}`}
                          >
                            {addingId === l.id ? '…' : 'Add'}
                          </button>
                        </div>
                      </>
                    )
                  })()}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <label htmlFor={`broadcast-draft-${l.id}`} className="sr-only">Message to {l.name}</label>
                <input
                  id={`broadcast-draft-${l.id}`}
                  value={drafts[l.id] || ''}
                  onChange={(e) => setDrafts((d) => ({ ...d, [l.id]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      send(l.id, l.name, l.member_count ?? (l.member_ids || []).length)
                    }
                  }}
                  placeholder={`Broadcast to ${l.name}…`}
                  maxLength={4000}
                  className="kz32-input" style={{ flex: 1, minWidth: 0 }}
                />
                <button
                  onClick={() => send(l.id, l.name, l.member_count ?? (l.member_ids || []).length)}
                  disabled={sendingId === l.id || !(drafts[l.id] || '').trim() || (l.member_count ?? (l.member_ids || []).length) === 0}
                  className="kz32-cta is-inline"
                  style={{ minHeight: 48, flexShrink: 0 }}
                  aria-label={`Send broadcast to ${l.name}`}
                >
                  <Send aria-hidden="true" /> Send
                </button>
              </div>
              {(l.member_count ?? (l.member_ids || []).length) === 0 && (
                <p className="kz32-meta">Add people to this list before sending.</p>
              )}
            </div>
          ))
        )}
      </div>
      {confirmAction && (
        <ConfirmDialog
          title={
            confirmAction.kind === 'list'
              ? 'Delete broadcast list?'
              : confirmAction.kind === 'send'
                ? 'Send this broadcast?'
                : 'Remove from this list?'
          }
          body={
            confirmAction.kind === 'list'
              ? `"${confirmAction.name}" will be deleted. Chats already sent stay.`
              : confirmAction.kind === 'send'
                ? `"${confirmAction.content.length > 120 ? `${confirmAction.content.slice(0, 120)}…` : confirmAction.content}" will go to ${confirmAction.count} ${confirmAction.count === 1 ? 'person' : 'people'} in "${confirmAction.name}", each as a private 1-1 chat. Anyone who blocked you or deleted their account is skipped.`
                : `@${confirmAction.username} will no longer receive broadcasts from this list.`
          }
          confirmLabel={confirmAction.kind === 'list' ? 'Delete' : confirmAction.kind === 'send' ? 'Send' : 'Remove'}
          tone={confirmAction.kind === 'send' ? 'primary' : 'danger'}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            const action = confirmAction
            setConfirmAction(null)
            if (action.kind === 'list') void doRemove(action.id)
            else if (action.kind === 'send') void doSend(action.id, action.name, action.content)
            else void doRemoveMember(action.id, action.userId)
          }}
        />
      )}
    </div>
  )
}
