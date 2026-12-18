import { useEffect, useState } from 'react'
import { statusApi, extendedApi } from '../services/api'
import { formatTime } from '../utils/format'
import { X, Plus, Eye, Trash2, Image as ImageIcon, Video, Type, Send, Music } from 'lucide-react'
import { VoiceRecorder } from './VoiceRecorder'
import { useAuthStore } from '../store/auth'

export function StatusPanel({ onClose, onViewer }: { onClose:()=>void, onViewer:(statuses:any[], idx:number)=>void }) {
  const [feed, setFeed]=useState<{my_status:any[], recent:any[], viewed:any[]}>({my_status:[], recent:[], viewed:[]})
  const [loading, setLoading]=useState(true)
  const [loadError, setLoadError]=useState(false)
  const [showComposer, setShowComposer]=useState(false)
  const [expandedViews, setExpandedViews]=useState<number|null>(null)
  // Own statuses with full viewer lists (/my includes viewers with names).
  const [myFull, setMyFull]=useState<any[]>([])
  const { user } = useAuthStore()

  const load=async ()=>{
    setLoading(true); setLoadError(false)
    try {
      const r=await statusApi.feed()
      if (r.success) setFeed(r.data); else setLoadError(true)
    } catch { setLoadError(true) } finally { setLoading(false) }
    try {
      const m=await statusApi.my()
      if (m.success) setMyFull(m.data || [])
    } catch {}
  }
  const myList = myFull.length > 0 || !loading ? myFull : feed.my_status
  useEffect(()=>{ load() }, [])

  const handleDelete=async (id:number)=>{
    if (!confirm('Delete status?')) return
    try { await statusApi.del(id); load() } catch { setLoadError(true) }
  }

  return (
    <div className="h-full flex flex-col bg-card">
      <div className="panel-head flex items-center justify-between p-4">
        <h2 className="panel-title">Status</h2>
        <button aria-label="Close status" title="Close" onClick={onClose} className="w-11 h-11 flex items-center justify-center hover:bg-muted rounded-full"><X className="w-4 h-4"/></button>
      </div>
      {loadError && (
        <div role="alert" className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm">
          <span>Status could not be loaded.</span>
          <button onClick={load} className="min-h-[40px] px-3 rounded-lg bg-muted font-medium shrink-0">Retry</button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        {/* My Status */}
        <div>
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">My Status</h3>
          <button onClick={()=> setShowComposer(!showComposer)} className="panel-row w-full flex items-center gap-3 p-3 rounded-2xl bg-muted hover:bg-accent border border-dashed">
            <div className="w-12 h-12 rounded-full kryzen-accent-gradient flex items-center justify-center text-white"><Plus className="w-6 h-6"/></div>
            <div className="text-left">
              <p className="text-sm font-medium">Add Status</p>
              <p className="text-xs text-muted-foreground">Tap to share</p>
            </div>
          </button>
          {showComposer && <StatusComposer onCreated={()=>{ setShowComposer(false); load() }} onClose={()=> setShowComposer(false)} />}
          {myList.length>0 && (
            <div className="mt-3 space-y-2">
              {myList.map((s:any)=> (
                <div key={s.id} className="p-2 rounded-xl bg-card border hover:bg-muted">
                  <div className="flex items-center gap-3 group">
                    <button onClick={()=> onViewer(myList, myList.findIndex((x:any)=> x.id===s.id))} className="flex items-center gap-3 flex-1 min-w-0 min-h-[44px] text-left">
                      <div className="w-10 h-10 rounded-full overflow-hidden bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white text-sm">
                        {s.media_url ? <img src={s.media_url} alt="" className="w-full h-full object-cover"/> : <span>{(s.content||'?')[0]}</span>}
                      </div>
                      <div>
                        <p className="text-sm font-medium truncate">{s.caption || s.content?.slice(0,20) || 'Status'}</p>
                        <p className="text-xs text-muted-foreground">{formatTime(s.created_at)} • {s.view_count ?? (s.viewers?.length || 0)} views</p>
                      </div>
                    </button>
                    <button aria-label="Delete this status" title="Delete status" onClick={()=> handleDelete(s.id)} className="w-11 h-11 shrink-0 flex items-center justify-center opacity-70 active:opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 hover:bg-background rounded-full"><Trash2 className="w-4 h-4 text-destructive"/></button>
                    <button aria-label="Who viewed this status" aria-expanded={expandedViews===s.id} onClick={()=> setExpandedViews(v=> v===s.id ? null : s.id)} className="w-11 h-11 shrink-0 flex items-center justify-center hover:bg-background rounded-full" title="Who viewed">
                      <Eye className="w-4 h-4 text-muted-foreground"/>
                    </button>
                  </div>
                  {expandedViews===s.id && (
                    <div className="mt-2 ml-1 pl-3 border-l space-y-1.5">
                      {(!s.viewers || s.viewers.length===0) ? (
                        <p className="text-xs text-muted-foreground py-1">No views yet</p>
                      ) : s.viewers.map((v:any)=> (
                        <div key={v.viewer_id} className="flex items-center gap-2 text-xs">
                          <div className="w-6 h-6 rounded-full overflow-hidden bg-muted flex items-center justify-center font-medium">
                            {v.avatar_url ? <img src={v.avatar_url} alt="" className="w-full h-full object-cover"/> : <span>{(v.display_name || v.username || '?')[0]}</span>}
                          </div>
                          <span className="font-medium">{v.display_name || v.username || 'Someone'}</span>
                          {v.viewed_at && <span className="text-muted-foreground">{formatTime(v.viewed_at)}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Recent */}
        <div>
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Recent Updates</h3>
          {loading ? <p className="text-xs text-muted-foreground">Loading...</p> : feed.recent.length===0 ? <div className="empty-art"><p className="text-2xl mb-1">📸</p><p className="text-sm text-muted-foreground">No recent updates</p></div> : (
            <div className="space-y-2">
              {feed.recent.map((s:any, i:number)=> (
                <button key={s.id} onClick={()=> onViewer(feed.recent, i)} className="panel-row w-full flex items-center gap-3 p-2 rounded-xl hover:bg-muted text-left">
                  <div className="avatar-ring w-10 h-10">
                    <div className="w-full h-full rounded-full bg-card p-0.5">
                      <div className="w-full h-full rounded-full overflow-hidden bg-muted flex items-center justify-center">
                        {s.avatar_url ? <img src={s.avatar_url} alt="" className="w-full h-full object-cover"/> : s.media_url ? <img src={s.media_url} alt="" className="w-full h-full object-cover"/> : <span className="text-xs">{(s.display_name || '?')[0]}</span>}
                      </div>
                    </div>
                  </div>
                  <div>
                    <p className="text-sm font-medium">{s.display_name}</p>
                    <p className="text-xs text-muted-foreground">{formatTime(s.created_at)}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Viewed */}
        {feed.viewed.length>0 && (
          <div>
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">Viewed</h3>
            <div className="space-y-2 opacity-60">
              {feed.viewed.map((s:any, i:number)=> (
                <button key={s.id} onClick={()=> onViewer(feed.viewed, i)} className="w-full flex items-center gap-3 p-2 rounded-xl hover:bg-muted text-left">
                  <div className="w-10 h-10 rounded-full overflow-hidden bg-muted flex items-center justify-center">
                      {s.media_url ? <img src={s.media_url} alt="" className="w-full h-full object-cover"/> : <span>{(s.display_name || '?')[0]}</span>}
                  </div>
                  <div>
                    <p className="text-sm font-medium">{s.display_name}</p>
                    <p className="text-xs text-muted-foreground">{formatTime(s.created_at)}</p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function StatusComposer({ onCreated, onClose }: { onCreated:()=>void, onClose:()=>void }) {
  const [tab, setTab]=useState<'text'|'image'|'video'|'audio'>('text')
  const [content, setContent]=useState('')
  const [caption, setCaption]=useState('')
  const [bg, setBg]=useState('bg-gradient-to-br from-violet-600 to-indigo-600')
  const [file, setFile]=useState<File|null>(null)
  const [privacy, setPrivacy]=useState('contacts')
  const [saving, setSaving]=useState(false)
  // "Selected" audience picker (lazy-loaded contacts).
  const [contacts, setContacts]=useState<any[]>([])
  const [selectedIds, setSelectedIds]=useState<number[]>([])
  const [contactsLoading, setContactsLoading]=useState(false)
  useEffect(()=>{
    if (privacy !== 'selected' || contacts.length > 0 || contactsLoading) return
    setContactsLoading(true)
    extendedApi.contacts()
      .then((r:any)=> { if (r?.success) setContacts(r.data || []) })
      .catch(()=>{})
      .finally(()=> setContactsLoading(false))
  }, [privacy])
  const toggleSelected = (id:number)=> setSelectedIds(s=> s.includes(id) ? s.filter(x=> x!==id) : [...s, id])

  const bgs=[
    'bg-gradient-to-br from-violet-600 to-indigo-600',
    'bg-gradient-to-br from-emerald-500 to-teal-600',
    'bg-gradient-to-br from-rose-500 to-orange-500',
    'bg-gradient-to-br from-blue-600 to-cyan-500',
    'bg-slate-900',
  ]

  const handleCreate=async ()=>{
    if (privacy==='selected' && selectedIds.length===0) { alert('Pick at least one person who can see this status'); return }
    setSaving(true)
    try {
      const allowed = privacy==='selected' ? JSON.stringify(selectedIds) : ''
      if (tab==='text') {
        const fd=new FormData()
        fd.append('content', content)
        fd.append('media_type','text')
        fd.append('background', bg)
        fd.append('privacy', privacy)
        if (allowed) fd.append('allowed_ids', allowed)
        const r=await statusApi.create(fd)
        if (r.success) onCreated()
      } else {
        if (!file) return alert('Select file')
        const fd=new FormData()
        fd.append('file', file)
        fd.append('media_type', tab)
        fd.append('caption', caption)
        fd.append('privacy', privacy)
        if (allowed) fd.append('allowed_ids', allowed)
        const r=await statusApi.createMedia(fd)
        if (r.success) onCreated()
      }
    } catch (e:any) { alert(e.response?.data?.detail || 'Failed') }
    finally { setSaving(false) }
  }

  return (
    <div className="mt-3 p-3 rounded-2xl bg-card border space-y-3">
      <div className="flex gap-2">
        {(['text','image','video','audio'] as const).map(t=> (
          <button key={t} onClick={()=> setTab(t)} aria-pressed={tab===t} className={`flex-1 min-h-[40px] py-1.5 rounded-full text-xs font-medium flex items-center justify-center gap-1 ${tab===t?'bg-primary text-primary-foreground':'bg-muted'}`}>
            {t==='text' ? <Type className="w-3 h-3"/> : t==='image' ? <ImageIcon className="w-3 h-3"/> : t==='video' ? <Video className="w-3 h-3"/> : <Music className="w-3 h-3"/>}{t}
          </button>
        ))}
      </div>

      {tab==='text' && (
        <>
          <div className="flex gap-1.5">
            {bgs.map(b=> <button key={b} onClick={()=> setBg(b)} aria-label={`Status background ${b.replace('bg-','').replace(/-/g,' ')}`} aria-pressed={bg===b} title="Status background" className={`w-10 h-10 rounded-full ${b} ${bg===b?'ring-2 ring-offset-2 ring-primary':''}`}/>)}
          </div>
          <div className={`h-32 rounded-xl flex items-center justify-center p-4 ${bg}`}>
            <textarea aria-label="Status text" value={content} onChange={e=> setContent(e.target.value)} placeholder="What's on your mind?" className="w-full h-full bg-transparent text-white placeholder:text-white/70 text-center text-lg outline-none resize-none" maxLength={200} />
          </div>
        </>
      )}

      {tab!=='text' && tab!=='audio' && (
        <>
          <input aria-label={tab==='image' ? 'Status image' : 'Status video'} type="file" accept={tab==='image' ? 'image/*' : 'video/*'} onChange={e=> setFile(e.target.files?.[0]||null)} className="w-full text-sm" />
          <input aria-label="Status caption" value={caption} onChange={e=> setCaption(e.target.value)} placeholder="Caption..." className="w-full px-3 py-2 rounded-xl bg-muted border outline-none text-sm" />
          {file && <p className="text-xs text-muted-foreground">{file.name} • {(file.size/1024).toFixed(1)}KB</p>}
        </>
      )}

      {tab==='audio' && (
        <>
          <VoiceRecorder onSend={(blob) => {
            const ext = (blob.type || '').includes('mp4') ? 'm4a' : 'webm'
            setFile(new File([blob], `voice-note.${ext}`, { type: blob.type || 'audio/webm' }))
          }} />
          <input aria-label="Status caption" value={caption} onChange={e=> setCaption(e.target.value)} placeholder="Caption..." className="w-full px-3 py-2 rounded-xl bg-muted border outline-none text-sm" />
          {file && <p className="text-xs text-muted-foreground">{file.name} • {(file.size/1024).toFixed(1)}KB</p>}
        </>
      )}

      <div>
        <label htmlFor="status-privacy" className="text-xs">Privacy</label>
        <select id="status-privacy" value={privacy} onChange={e=> setPrivacy(e.target.value)} className="w-full mt-1 px-2 min-h-[40px] rounded-lg bg-muted border text-sm">
          <option value="contacts">My contacts</option>
          <option value="selected">Selected</option>
          <option value="nobody">Nobody</option>
        </select>
        {privacy==='selected' && (
          <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border bg-muted/50 p-1.5 space-y-0.5">
            {contactsLoading && <p className="text-xs text-muted-foreground p-2">Loading contacts...</p>}
            {!contactsLoading && contacts.length===0 && <p className="text-xs text-muted-foreground p-2">No contacts yet — chat with someone first.</p>}
            {contacts.map((c:any)=> (
              <label key={c.id} className="flex items-center gap-2 px-2 min-h-[40px] rounded-md hover:bg-muted cursor-pointer text-sm">
                <input type="checkbox" checked={selectedIds.includes(c.id)} onChange={()=> toggleSelected(c.id)} className="rounded" />
                <span className="font-medium truncate">{c.display_name || c.username}</span>
                <span className="text-muted-foreground truncate">@{c.username}</span>
              </label>
            ))}
          </div>
        )}
        {privacy==='selected' && selectedIds.length>0 && (
          <p className="text-[11px] text-muted-foreground mt-1">{selectedIds.length} selected</p>
        )}
      </div>

      <div className="flex gap-2">
        <button onClick={handleCreate} disabled={saving} className="flex-1 py-2 rounded-xl bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50 flex items-center justify-center gap-1"><Send className="w-3 h-3"/>{saving?'Publishing...':'Publish'}</button>
        <button onClick={onClose} className="px-4 py-2 rounded-xl bg-muted text-sm">Cancel</button>
      </div>
    </div>
  )
}
