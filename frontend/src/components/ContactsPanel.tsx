import { useEffect, useRef, useState } from 'react'
import { extendedApi, usersApi } from '../services/api'
import { Contact, Search, MessageCircle, MessageSquareShare, X, Users } from 'lucide-react'
import { initials } from '../utils/format'
import { prettyPreview } from '../utils/messageEffects'
import { useDebounce } from '../hooks/useDebounce'
import { useChatStore } from '../store/chat'
import { useAuthStore } from '../store/auth'
import { useProfileViewStore } from '../store/profileView'

export function ContactsPanel({ onClose, onChat, onSelectConversation, onShare }: { onClose:()=>void, onChat:(user:any)=>void, onSelectConversation?:(cid:number)=>void, onShare?:(user:any)=>void }) {
  const [contacts, setContacts]=useState<any[]>([])
  const [q, setQ]=useState('')
  const debounced=useDebounce(q, 300)
  const [searchRes, setSearchRes]=useState<any[]>([])
  const [loading, setLoading]=useState(true)
  const [loadError, setLoadError]=useState(false)
  const [searching, setSearching]=useState(false)
  const [searchError, setSearchError]=useState(false)
  const searchSeq = useRef(0)
  const conversations = useChatStore(s => s.conversations)
  const fetchConversations = useChatStore(s => s.fetchConversations)
  const currentUserId = useAuthStore(s => s.user?.id)
  const openProfile = useProfileViewStore(s => s.openProfile)

  // Map contact user_id -> total unread across 1-1 conversations with them,
  // plus the full group list (unread-first) so contacts AND groups show.
  const unreadByUser: Record<number, number> = {}
  const groups: any[] = []
  for (const c of conversations as any[]) {
    if (c.is_group) { groups.push(c); continue }
    if (!c.unread_count) continue
    const other = (c.members || []).find((m: any) => m.user_id !== currentUserId)
    if (other) unreadByUser[other.user_id] = (unreadByUser[other.user_id] || 0) + c.unread_count
  }
  groups.sort((a, b) => (b.unread_count || 0) - (a.unread_count || 0))

  // Make sure we have conversation data even if the panel opens first.
  useEffect(() => {
    if (conversations.length === 0) fetchConversations().catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadContacts=()=>{
    setLoading(true); setLoadError(false)
    extendedApi.contacts().then(r=>{ if(r.success) setContacts(r.data); else setLoadError(true) }).catch(()=> setLoadError(true)).finally(()=> setLoading(false))
  }
  useEffect(()=>{ loadContacts() }, [])

  useEffect(()=>{
    if (!debounced) { setSearchRes([]); setSearching(false); setSearchError(false); return }
    // Guard against out-of-order responses: only the latest query wins.
    const seq = ++searchSeq.current
    setSearching(true); setSearchError(false)
    usersApi.search(debounced).then(r=>{
      if (seq !== searchSeq.current) return
      if (r.success) setSearchRes(r.data); else setSearchError(true)
    }).catch(()=>{ if (seq === searchSeq.current) setSearchError(true) }).finally(()=>{ if (seq === searchSeq.current) setSearching(false) })
  }, [debounced])

  const list = q ? searchRes : contacts
  const visibleGroups = q
    ? groups.filter(g => (g.title || '').toLowerCase().includes(q.toLowerCase()))
    : groups

  return (
    <div className="h-full flex flex-col bg-card">
      <div className="panel-head flex items-center justify-between p-4">
        <h2 className="panel-title"><Contact className="w-4 h-4"/> Contacts</h2>
        <button aria-label="Close contacts" title="Close" onClick={onClose} className="panel-nav-btn"><X className="panel-nav-icon" aria-hidden="true"/></button>
      </div>
      <div className="p-3 border-b">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground"/>
          <input aria-label="Search contacts" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search contacts..." className="w-full pl-9 pr-3 min-h-[44px] rounded-xl bg-muted outline-none text-base"/>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {visibleGroups.length > 0 && (
          <div className="pb-1">
            <p className="px-2 pt-1 pb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Groups{q ? ' • matching' : ''}</p>
            {visibleGroups.map(g => (
              <button key={`g-${g.id}`} onClick={() => onSelectConversation?.(g.id)} className="panel-row w-full text-left flex items-center gap-3 p-2.5 rounded-xl hover:bg-muted" aria-label={g.unread_count > 0 ? `Open ${g.title}, ${g.unread_count} unread` : `Open ${g.title}`}>
                <div className="relative w-10 h-10 rounded-full bg-gradient-to-br from-emerald-500 to-teal-600 text-white flex items-center justify-center overflow-visible shrink-0">
                  <div className="w-full h-full rounded-full flex items-center justify-center overflow-hidden">
                  {g.avatar_url ? <img src={g.avatar_url} loading="lazy" decoding="async" className="w-full h-full object-cover" alt="" /> : <Users className="w-4 h-4" />}
                  </div>
                  {g.unread_count > 0 && (
                    <span aria-hidden="true" className="conv-unread" style={{ position: 'absolute', top: -6, right: -8 }}>
                      {g.unread_count > 99 ? '99+' : g.unread_count}
                    </span>
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium truncate">{g.title}</p>
                  <p className="text-xs text-muted-foreground truncate">{(g.members || []).length} members{g.unread_count > 0 ? ` • ${g.unread_count} new` : g.last_message?.content ? ` • ${prettyPreview(g.last_message.content as string).slice(0, 30)}` : ''}</p>
                </div>
              </button>
            ))}
          </div>
        )}
        <p className="px-2 pt-1 pb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Contacts</p>
        {loading ? <p role="status" className="text-sm text-muted-foreground p-4">Loading contacts...</p>
        : loadError && !q ? (
          <div role="alert" className="p-4 text-center space-y-3">
            <p className="text-sm text-muted-foreground">Contacts could not be loaded.</p>
            <button onClick={loadContacts} className="min-h-[40px] px-4 rounded-xl bg-muted text-sm font-medium">Retry</button>
          </div>
        ) : q && searching ? <p role="status" className="text-sm text-muted-foreground p-4">Searching…</p>
        : q && searchError ? <p role="alert" className="text-sm text-muted-foreground p-4 text-center">Search failed. Check your connection and try again.</p>
        : list.length===0 ? (
          <p className="text-sm text-muted-foreground p-4 text-center">{q ? 'No users found' : 'No contacts yet. Search to start chatting.'}</p>
        ) : list.map(u=> {
          const unread = unreadByUser[u.id] || 0
          return (
          <div key={u.id} className="panel-row flex items-center gap-3 p-2.5 rounded-xl hover:bg-muted">
            <button type="button" onClick={() => u.username && openProfile(u.username)} aria-label={`View ${u.display_name}'s profile`} className="flex items-center gap-3 flex-1 min-w-0 min-h-[48px] text-left rounded-xl">
            <div className="relative w-10 h-10 rounded-full kryzen-accent-gradient text-white flex items-center justify-center overflow-visible shrink-0">
              <div className="w-full h-full rounded-full flex items-center justify-center overflow-hidden">
                {u.avatar_url ? <img src={u.avatar_url} loading="lazy" decoding="async" className="w-full h-full object-cover" alt=""/> : initials(u.display_name)}
              </div>
              {unread > 0 && (
                <span aria-hidden="true" className="conv-unread" style={{ position: 'absolute', top: -6, right: -8 }}>
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{u.display_name}</p>
              <p className="text-xs text-muted-foreground truncate">@{u.username} • {u.is_online ? 'Online' : 'Offline'}</p>
            </div>
            </button>
            <div className="flex items-center gap-1 shrink-0">
              {onShare && (
                <button onClick={()=> onShare(u)} className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-muted text-muted-foreground hover:text-foreground transition" aria-label={`Share ${u.display_name}`} title="Share contact">
                  <MessageSquareShare className="w-4 h-4"/>
                </button>
              )}
              <button onClick={()=> onChat(u)} className="w-11 h-11 flex items-center justify-center rounded-full bg-primary text-primary-foreground" aria-label={`Chat with ${u.display_name}`}><MessageCircle className="w-4 h-4"/></button>
            </div>
          </div>
          )
        })}
      </div>
    </div>
  )
}
