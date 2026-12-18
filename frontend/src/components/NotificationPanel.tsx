import { useState } from 'react'
import { useChatStore } from '../store/chat'
import { Bell, X, CheckCheck } from 'lucide-react'
import { extendedApi } from '../services/api'
import { prettyPreview } from '../utils/messageEffects'

export function NotificationPanel({ onClose, onSelect }: { onClose:()=>void, onSelect:(cid:number)=>void }) {
  const conversations = useChatStore(s=> s.conversations)
  const unread = conversations.filter(c=> c.unread_count>0)
  const total = unread.reduce((a,b)=> a+b.unread_count, 0)

  const [marking, setMarking]=useState(false)
  const [markError, setMarkError]=useState(false)
  const handleMarkAll=async ()=>{
    if (marking) return
    setMarking(true); setMarkError(false)
    try {
      await extendedApi.markNotificationsRead()
      await useChatStore.getState().fetchConversations()
    } catch { setMarkError(true) } finally { setMarking(false) }
  }

  return (
    <div className="h-full flex flex-col bg-card">
      <div className="flex items-center justify-between p-4 border-b">
        <h2 className="font-semibold flex items-center gap-2"><Bell className="w-4 h-4"/> Notifications {total>0 && <span className="px-2 py-0.5 rounded-full bg-primary text-primary-foreground text-xs">{total}</span>}</h2>
        <button aria-label="Close notifications" title="Close" onClick={onClose} className="w-11 h-11 flex items-center justify-center hover:bg-muted rounded-full"><X className="w-4 h-4"/></button>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {unread.length===0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            <Bell className="w-8 h-8 mx-auto mb-2 opacity-30"/>
            <p>No new notifications</p>
            <p className="text-xs">You're all caught up!</p>
          </div>
        ) : unread.map(c=> (
          <button key={c.id} aria-label={`Open ${c.title}, ${c.unread_count} unread`} onClick={()=> onSelect(c.id)} className="w-full text-left p-3 rounded-xl bg-muted hover:bg-accent border min-w-0">
            <p className="text-sm font-medium truncate">{c.title}</p>
            <p className="text-xs text-muted-foreground truncate">{prettyPreview(c.last_message?.content)?.slice(0,60)}</p>
            <p className="text-[11px] mt-1 px-2 py-0.5 rounded-full bg-gradient-to-r from-red-500 to-orange-500 text-white font-bold inline-block shadow-[0_0_10px_3px_rgba(239,68,68,0.5)]">{c.unread_count} new</p>
          </button>
        ))}
      </div>
      {total>0 && <div className="p-3 border-t space-y-2">{markError && <p role="alert" className="text-sm text-destructive text-center">Could not mark as read. Try again.</p>}<button disabled={marking} onClick={handleMarkAll} className="w-full min-h-[44px] rounded-xl bg-primary text-primary-foreground text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50"><CheckCheck className="w-4 h-4"/> {marking ? 'Marking…' : 'Mark all as read'}</button></div>}
    </div>
  )
}
