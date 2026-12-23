import { useState, useEffect } from 'react'
import { eventApi } from '../services/api'
import { useToastStore } from '../store/toast'
import { CalendarDays } from 'lucide-react'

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

  if (loading) return (
    <div className="kz29-panel flex flex-col h-full p-3 space-y-2" role="status" aria-label="Loading events">
      <p className="text-sm text-muted-foreground">Loading events...</p>
      <div className="kz29-skeleton h-24" aria-hidden="true" />
      <div className="kz29-skeleton h-24" aria-hidden="true" />
    </div>
  )

  return (
    <div className="kz29-panel flex flex-col h-full">
      {/* Phase 29.1: no second "Events" heading — ChatPanels already
          renders the panel title + close above this. */}
      <div className="flex items-center justify-end px-3 pt-3">
        <button onClick={() => setShowCreate(!showCreate)} aria-expanded={showCreate} aria-label="New event" className="kz29-cta text-sm px-4">+ New</button>
      </div>
      {showCreate && (
        <div className="kz29-card mx-3 mt-3 space-y-2">
          <input aria-label="Event title" value={title} onChange={e => setTitle(e.target.value)} placeholder="Event title" className="kz29-input input w-full text-sm px-3" />
          <textarea aria-label="Event description" value={description} onChange={e => setDescription(e.target.value)} placeholder="Description" className="kz29-input input w-full text-sm px-3 py-2.5 resize-none h-16" />
          <div className="grid grid-cols-2 gap-2">
            <input aria-label="Event date and time" type="datetime-local" value={eventDate} onChange={e => setEventDate(e.target.value)} className="kz29-input input text-sm px-3 min-w-0" />
            <input aria-label="Event location" value={location} onChange={e => setLocation(e.target.value)} placeholder="Location" className="kz29-input input text-sm px-3 min-w-0" />
          </div>
          <div className="flex gap-2">
            <button onClick={handleCreate} className="kz29-cta text-sm px-5">Create</button>
            <button onClick={() => setShowCreate(false)} className="kz29-chip text-sm px-4" style={{ minHeight: 44 }}>Cancel</button>
          </div>
        </div>
      )}
      <div className="kz29-list flex-1 overflow-y-auto p-3">
        {loadError ? (
          <div className="kz29-empty" role="alert">
            <p className="text-sm font-semibold">Could not load events</p>
            <p className="text-xs text-muted-foreground mt-1">Check your connection and try again.</p>
            <button onClick={() => void load()} className="kz29-cta mt-3 px-5 text-sm">Retry</button>
          </div>
        ) : events.length === 0 && (
          <div className="kz29-empty">
            <CalendarDays aria-hidden="true" />
            <p className="text-sm font-semibold">No events yet</p>
            <p className="text-xs text-muted-foreground mt-1">Plan something for this chat with + New.</p>
          </div>
        )}
        {events.map(ev => (
          <EventCard key={ev.id} ev={ev} userId={userId} onRespond={handleRespond} />
        ))}
      </div>
    </div>
  )
}

export function EventCard({ ev, userId, onRespond }: { ev: Event; userId: number; onRespond: (id: number, response: string) => void }) {
  const when = ev.event_date ? new Date(ev.event_date) : null
  const hasDate = !!when && !Number.isNaN(when.getTime())
  return (
    <div className="kryzen-feature-card kz29-card flex gap-3">
      {hasDate && (
        <div className="kz29-date-badge" aria-hidden="true">
          <b>{when!.getDate()}</b>
          <span>{when!.toLocaleString([], { month: 'short' })}</span>
        </div>
      )}
      <div className="flex-1 min-w-0">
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
              style={{ minHeight: 44 }}
              className={`kz29-chip ${isMe ? 'kz29-chip-gold' : ''}`}>
              {labels[r]} {count > 0 && `(${count})`}
            </button>
          )
        })}
      </div>
      </div>
    </div>
  )
}
