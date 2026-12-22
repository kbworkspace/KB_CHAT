import { useState, useEffect } from 'react'
import { scheduledApi } from '../services/api'
import { useToastStore } from '../store/toast'

interface ScheduledItem {
  id: number
  content: string
  scheduled_at: string
  sent: boolean
}

export default function ScheduleMessage({ convId }: { convId: number }) {
  const [items, setItems] = useState<ScheduledItem[]>([])
  const [loading, setLoading] = useState(true)
  const [content, setContent] = useState('')
  const [scheduledAt, setScheduledAt] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [loadError, setLoadError] = useState(false)
  const toast = useToastStore((s) => s.push)

  const load = async () => {
    setLoadError(false)
    try {
      const res = await scheduledApi.list(convId)
      if (res?.success === false) throw new Error('load failed')
      setItems(res.data || [])
    } catch {
      setLoadError(true)
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [convId])

  const handleSend = async () => {
    if (!content.trim() || !scheduledAt) return
    try {
      if (editingId) {
        await scheduledApi.update(editingId, { content, scheduled_at: scheduledAt })
        setEditingId(null)
      } else {
        await scheduledApi.create(convId, { content, scheduled_at: scheduledAt })
      }
      setContent(''); setScheduledAt('')
      load()
    } catch {
      toast(editingId ? 'Could not update the scheduled message — try again.' : 'Could not schedule the message — try again.', 'error')
    }
  }

  const handleCancel = async (id: number) => {
    try {
      await scheduledApi.cancel(id)
      load()
    } catch {
      toast('Could not cancel the scheduled message — try again.', 'error')
    }
  }

  const handleEdit = (item: ScheduledItem) => {
    setContent(item.content)
    setScheduledAt(item.scheduled_at)
    setEditingId(item.id)
  }

  if (loading) return <div className="p-4 text-sm text-muted-foreground">Loading...</div>

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-[var(--border)]">
        <h3 className="font-semibold text-sm">Scheduled Messages</h3>
      </div>
      <div className="p-3 border-b border-[var(--border)] bg-[var(--bg-secondary)] space-y-2">
        <textarea aria-label="Scheduled message" value={content} onChange={e => setContent(e.target.value)} placeholder="Message content" className="input w-full text-sm resize-none h-16" />
        <input aria-label="Scheduled date and time" type="datetime-local" value={scheduledAt} onChange={e => setScheduledAt(e.target.value)} className="input w-full text-sm" />
        <div className="flex gap-2">
          <button onClick={handleSend} className="text-sm px-4 min-h-[40px] rounded-lg bg-[var(--primary)] text-white font-medium">
            {editingId ? 'Update' : 'Schedule'}
          </button>
          {editingId && <button onClick={() => { setEditingId(null); setContent(''); setScheduledAt('') }} className="text-sm px-4 min-h-[40px] rounded-lg border border-[var(--border)]">Cancel Edit</button>}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {loadError ? (
          <div className="text-center py-8" role="alert">
            <p className="text-sm font-semibold">Could not load scheduled messages</p>
            <p className="text-xs text-muted-foreground mt-1">Check your connection and try again.</p>
            <button onClick={() => void load()} className="mt-3 px-4 min-h-[44px] rounded-lg bg-[var(--primary)] text-white text-sm font-medium">Retry</button>
          </div>
        ) : items.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No scheduled messages</p>}
        {items.map(item => (
          <div key={item.id} className="p-3 rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)]">
            <p className="text-sm">{item.content}</p>
            <div className="flex items-center justify-between mt-2">
              <span className="text-xs text-muted-foreground">📅 {new Date(item.scheduled_at).toLocaleString()}</span>
              <div className="flex gap-1">
                {!item.sent && (
                  <>
                    <button onClick={() => handleEdit(item)} className="text-xs px-3 min-h-[44px] rounded border border-[var(--border)] hover:bg-[var(--bg-tertiary)]">Edit</button>
                    <button onClick={() => handleCancel(item.id)} className="text-xs px-3 min-h-[44px] rounded border border-red-500/30 text-red-400 hover:bg-red-500/10">Cancel</button>
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
