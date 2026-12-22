import { useState, useEffect } from 'react'
import { Search, UserPlus } from 'lucide-react'
import { usersApi } from '../services/api'
import { useDebounce } from '../hooks/useDebounce'
import { initials } from '../utils/format'

export function UserSearch({ onSelect }: { onSelect:(user:any)=>void }) {
  const [q, setQ]=useState('')
  const debounced=useDebounce(q, 350)
  const [results, setResults]=useState<any[]>([])
  const [loading, setLoading]=useState(false)
  const [error, setError]=useState(false)
  const [retryTick, setRetryTick]=useState(0)

  useEffect(()=>{
    if (!debounced || debounced.length<1) { setResults([]); setError(false); return }
    let live = true
    setLoading(true)
    setError(false)
    usersApi.search(debounced).then(res=>{
      if (!live) return
      if (res.success) setResults(res.data || [])
      else { setResults([]); setError(true) }
    }).catch(()=>{
      if (live) { setResults([]); setError(true) }
    }).finally(()=> { if (live) setLoading(false) })
    return () => { live = false }
  }, [debounced, retryTick])

  return (
    <div className="p-3">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
        <input aria-label="Search users by username or name" value={q} onChange={e=>setQ(e.target.value)} placeholder="Search by username or name..." className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-muted border border-transparent focus:border-primary focus:bg-background outline-none text-sm" />
      </div>
      <div className="mt-3 space-y-2 max-h-72 overflow-y-auto">
        {loading && <p className="text-xs text-muted-foreground p-2">Searching...</p>}
        {!loading && error && (
          <div className="p-2 text-center" role="alert">
            <p className="text-xs text-destructive">Search failed — check your connection.</p>
            <button onClick={()=>setRetryTick(n=>n+1)} className="mt-2 px-4 min-h-[44px] rounded-lg bg-primary text-primary-foreground text-xs font-medium">Retry</button>
          </div>
        )}
        {!loading && results.map(u=> (
          <div key={u.id} className="flex items-center gap-3 p-2 rounded-xl hover:bg-muted">
            <div className="w-10 h-10 rounded-full kryzen-accent-gradient text-white flex items-center justify-center overflow-hidden">
              {u.avatar_url ? <img src={u.avatar_url} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover" /> : <span className="text-sm font-semibold">{initials(u.display_name)}</span>}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate">{u.display_name}</p>
              <p className="text-xs text-muted-foreground truncate">@{u.username}</p>
            </div>
            <button onClick={()=>onSelect(u)} className="px-3 py-1.5 rounded-full bg-primary text-primary-foreground text-xs font-medium flex items-center gap-1 hover:bg-primary/90"><UserPlus className="w-3 h-3"/> Chat</button>
          </div>
        ))}
        {!loading && !error && debounced && results.length===0 && <p className="text-xs text-muted-foreground p-2 text-center">No users found.</p>}
      </div>
    </div>
  )
}
