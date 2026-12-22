import { useState, useEffect } from 'react'
import { eventApi } from '../services/api'
import { useToastStore } from '../store/toast'

interface Event {
  id: number
  title: string
  description?: string
  event_date?: string
  location?: string
  creator_name: string
  going_count: number
  maybe_count: number
  cant_go_count: number
  going: number[]
  maybe: number[]
  cant_go: number[]
}

export default function EventPanel({ convId, userId }: { convId: number; userId: number }) {
  const [events, setEvents] = useState<Event[]>([])
  const [loading, setLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [eventDate, setEventDate] = useState('')
  const [location, setLocation] = useState('')
  const [loadError, setLoadError] = useState(false)
  const toast = useToastStore((s) => s.push)

  const load = async () => {
    setLoadError(false)
    try {
      const res = await eventApi.list(convId)
      if (res?.success === false) throw new Error('load failed')
      setEvents(res.data || [])
    } catch {
      setLoadError(true)
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [convId])

  const handleCreate = async () => {
    if (!title.trim()) return
    try {
      await eventApi.create(convId, { title, description, event_date: eventDate || undefined, location: location || undefined })
      setTitle(''); setDescription(''); setEventDate(''); setLocation('')
      setShowCreate(false)
      load()
    } catch {
      toast('Could not create the event — try again.', 'error')
    }
  }

  const handleRespond = async (eid: number, response: string) => {
    try {
      await eventApi.respond(eid, response)
      load()
    } catch {
      toast('Could not save your response — try again.', 'error')
    }
  }

  if (loading) return <div className="p-4 text-sm text-muted-foreground">Loading events...</div>

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-[var(--border)] flex items-center justify-between">
        <h3 className="font-semibold text-sm">Events</h3>
        <button onClick={() => setShowCreate(!showCreate)} className="text-sm px-3 min-h-[40px] rounded-lg bg-[var(--primary)] text-white font-medium">+ New</button>
      </div>
      {showCreate && (
        <div className="p-3 border-b border-[var(--border)] space-y-2 bg-[var(--bg-secondary)]">
          <input aria-label="Event title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Event title" className="input w-full text-sm" />
          <textarea aria-label="Event description" value={description} onChange={e => setDescription(e.target.value)} placeholder="Description" className="input w-full text-sm resize-none h-16" />
          <div className="grid grid-cols-2 gap-2">
            <input aria-label="Event date and time" type="datetime-local" value={eventDate} onChange={e => setEventDate(e.target.value)} className="input text-sm" />
            <input aria-label="Event location" value={location} onChange={e => setLocation(e.target.value)} placeholder="Location" className="input text-sm" />
          </div>
          <div className="flex gap-2">
            <button onClick={handleCreate} className="text-sm px-4 min-h-[40px] rounded-lg bg-[var(--primary)] text-white font-medium">Create</button>
            <button onClick={() => setShowCreate(false)} className="text-sm px-4 min-h-[40px] rounded-lg border border-[var(--border)]">Cancel</button>
          </div>
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {loadError ? (
          <div className="text-center py-8" role="alert">
            <p className="text-sm font-semibold">Could not load events</p>
            <p className="text-xs text-muted-foreground mt-1">Check your connection and try again.</p>
            <button onClick={() => void load()} className="mt-3 px-4 min-h-[44px] rounded-lg bg-[var(--primary)] text-white text-sm font-medium">Retry</button>
          </div>
        ) : events.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No events yet</p>}
        {events.map(ev => (
          <EventCard key={ev.id} ev={ev} userId={userId} onRespond={handleRespond} />
        ))}
      </div>
    </div>
  )
}

export function EventCard({ ev, userId, onRespond }: { ev: Event; userId: number; onRespond: (id: number, response: string) => void }) {
  return (
    <div className="kryzen-feature-card">
      <div className="font-semibold text-sm leading-snug break-words">{ev.title}</div>
      {ev.description && <div className="text-xs text-muted-foreground mt-1 break-words">{ev.description}</div>}
      <div className="flex flex-wrap gap-2 mt-2 text-xs text-muted-foreground">
        {ev.event_date && <span>📅 {new Date(ev.event_date).toLocaleString()}</span>}
        {ev.location && <span>📍 {ev.location}</span>}
      </div>
      <div className="text-xs text-muted-foreground mt-1">Created by {ev.creator_name}</div>
      <div className="flex flex-wrap gap-1.5 mt-2.5">
        {(['going', 'maybe', 'cant_go'] as const).map(r => {
          const labels = { going: '✅ Going', maybe: '🤔 Maybe', cant_go: '❌ Can\'t' }
          const count = r === 'going' ? ev.going_count : r === 'maybe' ? ev.maybe_count : ev.cant_go_count
          const selected = r === 'going' ? ev.going : r === 'maybe' ? ev.maybe : ev.cant_go
          const isMe = (selected || []).includes(userId)
          return (
            <button key={r} onClick={() => onRespond(ev.id, r)} aria-pressed={isMe}
              className={`text-xs px-3 min-h-[40px] rounded-full border transition-colors ${isMe ? 'bg-[var(--primary)] text-white border-[var(--primary)]' : 'border-[var(--border)] hover:border-[var(--primary)]'}`}>
              {labels[r]} {count > 0 && `(${count})`}
            </button>
          )
        })}
      </div>
    </div>
  )
}
