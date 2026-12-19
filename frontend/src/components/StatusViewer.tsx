import { useEffect, useState, useRef } from 'react'
import { X, Eye, Reply, ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import { statusApi, convApi, msgApi } from '../services/api'
import { useFocusTrap } from '../hooks/useDismiss'

export function StatusViewer({ statuses, startIndex, onClose }: { statuses:any[], startIndex:number, onClose:()=>void }) {
  const [idx, setIdx]=useState(startIndex)
  const [paused, setPaused]=useState(false)
  const [progress, setProgress]=useState(0)
  const [reply, setReply]=useState('')
  const [replyState, setReplyState]=useState<'idle'|'sending'|'sent'|'error'>('idle')
  const sendReply=async()=>{ const t=reply.trim(); if(!t||!cur||replyState==='sending') return; setReplyState('sending'); try{ const c=await convApi.create({ participant_id:cur.user_id }); const cid=c?.data?.id; if(!cid) throw new Error('no conversation'); await msgApi.send(cid,{ content:t }); setReply(''); setReplyState('sent') }catch{ setReplyState('error') } }
  const timerRef=useRef<any>(null)
  const dialogRef=useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, !!statuses[idx], 'container')
  const cur=statuses[idx]

  useEffect(()=>{
    if (!cur) return
    setProgress(0)
    if (paused) return
    const duration = cur.media_type==='video' ? 15000 : cur.media_type==='audio' ? 30000 : 5000
    const start=Date.now()
    timerRef.current=setInterval(()=>{
      const elapsed=Date.now()-start
      const p=Math.min(100, (elapsed/duration)*100)
      setProgress(p)
      if (p>=100) {
        clearInterval(timerRef.current)
        if (idx < statuses.length-1) setIdx(i=>i+1)
        else onClose()
      }
    }, 50)
    return ()=> clearInterval(timerRef.current)
  }, [idx, cur, paused])

  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if (e.key==='Escape') onClose()
      if (e.key==='ArrowLeft') setIdx(i=> Math.max(0, i-1))
      if (e.key==='ArrowRight') setIdx(i=> Math.min(statuses.length-1, i+1))
      if (e.key===' ' && !/INPUT|TEXTAREA|BUTTON/.test((e.target as HTMLElement)?.tagName || '')) { e.preventDefault(); setPaused(p=>!p) }
    }
    window.addEventListener('keydown', onKey)
    return ()=> window.removeEventListener('keydown', onKey)
  }, [statuses.length])

  // mark viewed
  useEffect(()=>{
    if (cur && !cur.is_own) statusApi.view(cur.id)
  }, [idx])

  if (!cur) return null

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Status viewer" className="fixed inset-0 z-[90] bg-black flex flex-col fullscreen-modal" onClick={()=> setPaused(!paused)}>
      {/* progress */}
      <div className="flex gap-1 p-2 pt-[max(8px,env(safe-area-inset-top))]">
        {statuses.map((_,i)=> (
          <div key={i} className="flex-1 h-1 bg-white/20 rounded-full overflow-hidden">
            <div className="h-full bg-white transition-all" style={{width: i<idx ? '100%' : i===idx ? `${progress}%` : '0%'}}/>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between p-3 text-white">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-full overflow-hidden bg-muted">
            {cur.avatar_url ? <img src={cur.avatar_url} alt="" className="w-full h-full object-cover"/> : <span className="flex items-center justify-center w-full h-full text-xs">{(cur.display_name || '?')[0]}</span>}
          </div>
          <div>
            <p className="text-sm font-medium">{cur.display_name}</p>
            <p className="text-xs text-white/60">{new Date(cur.created_at).toLocaleTimeString()}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {cur.is_own && <span className="text-xs flex items-center gap-1"><Eye className="w-3 h-3"/>{cur.view_count}</span>}
          <button aria-label={paused ? 'Play status' : 'Pause status'} title={paused ? 'Play' : 'Pause'} onClick={(e)=>{ e.stopPropagation(); setPaused(!paused)}} className="w-11 h-11 flex items-center justify-center hover:bg-white/10 rounded-full">{paused ? <Play className="w-4 h-4"/> : <Pause className="w-4 h-4"/>}</button>
          <button aria-label="Close status" title="Close" onClick={onClose} className="w-11 h-11 flex items-center justify-center hover:bg-white/10 rounded-full"><X className="w-5 h-5"/></button>
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center relative p-4" onClick={e=>e.stopPropagation()}>
        <button aria-label="Previous status" disabled={idx===0} onClick={()=> setIdx(i=> Math.max(0,i-1))} className="absolute left-2 sm:left-4 w-11 h-11 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white disabled:opacity-30"><ChevronLeft className="w-5 h-5"/></button>
        <div className={`max-w-md w-full h-[70vh] rounded-2xl overflow-hidden flex items-center justify-center ${cur.background || 'bg-gradient-to-br from-violet-600 to-indigo-600'}`}>
          {cur.media_type==='text' ? (
            <p className="text-white text-xl font-semibold p-8 text-center break-words">{cur.content}</p>
          ) : cur.media_type==='image' ? (
            <img src={cur.media_url} alt={cur.caption || `Status photo from ${cur.display_name || 'someone'}`} className="w-full h-full object-contain" />
          ) : cur.media_type==='audio' ? (
            <div className="flex flex-col items-center gap-4 p-8 w-full">
              <span className="text-5xl">🎙</span>
              <audio src={cur.media_url} controls autoPlay className="w-full max-w-xs" />
              {cur.caption && <p className="text-white/80 text-sm text-center break-words">{cur.caption}</p>}
            </div>
          ) : (
            <video src={cur.media_url} controls autoPlay playsInline className="w-full h-full object-contain" />
          )}
        </div>
        <button aria-label="Next status" disabled={idx>=statuses.length-1} onClick={()=> setIdx(i=> Math.min(statuses.length-1,i+1))} className="absolute right-2 sm:right-4 w-11 h-11 flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white disabled:opacity-30"><ChevronRight className="w-5 h-5"/></button>
      </div>

      {replyState==='sent' && <p role="status" className="px-4 text-sm text-emerald-300">Reply sent</p>}
      {replyState==='error' && <p role="alert" className="px-4 text-sm text-red-300">Reply could not be sent. Try again.</p>}
      <div className="p-4 pb-[max(16px,env(safe-area-inset-bottom))] flex gap-2" onClick={e=>e.stopPropagation()}>
        <input aria-label="Reply to status" value={reply} onChange={e=>{ setReply(e.target.value); if(replyState!=='idle') setReplyState('idle') }} placeholder="Reply..." className="flex-1 min-w-0 px-4 min-h-[44px] rounded-full bg-white/10 text-white placeholder:text-white/60 outline-none border border-white/10 text-base" onKeyDown={e=>{ if(e.key==='Enter') void sendReply() }} />
        <button aria-label="Send reply" title="Send reply" disabled={!reply.trim()||replyState==='sending'} onClick={()=>void sendReply()} className="w-11 h-11 shrink-0 flex items-center justify-center rounded-full bg-white text-black disabled:opacity-40"><Reply className="w-4 h-4"/></button>
      </div>
    </div>
  )
}
