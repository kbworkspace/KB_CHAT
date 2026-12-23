import { useState, useEffect } from 'react'
import { insightsApi } from '../services/api'
import { Lightbulb } from 'lucide-react'

interface Insights {
  total_messages: number
  my_messages: number
  images: number
  videos: number
  files: number
  audio: number
  shared_days: number
  total_media_bytes: number
  top_chatters?: { user_id: number; display_name?: string | null; username?: string | null; count: number; is_me: boolean }[]
}

function formatBytes(bytes: number) {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i]
}

export default function ChatInsights({ convId }: { convId: number }) {
  const [data, setData] = useState<Insights | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [retryTick, setRetryTick] = useState(0)

  useEffect(() => {
    let live = true
    setLoading(true)
    setError(false)
    insightsApi.chat(convId).then(r => {
      if (!live) return
      if (r?.success === false) { setData(null); setError(true) }
      else setData(r.data ?? null)
    }).catch(() => { if (live) { setData(null); setError(true) } })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [convId, retryTick])

  if (loading) return (
    <div className="kz29-panel p-3 space-y-2" role="status" aria-label="Loading insights">
      <p className="text-sm text-muted-foreground">Loading insights...</p>
      <div className="grid grid-cols-2 gap-2" aria-hidden="true">
        <div className="kz29-skeleton h-24" /><div className="kz29-skeleton h-24" />
        <div className="kz29-skeleton h-24" /><div className="kz29-skeleton h-24" />
      </div>
    </div>
  )
  if (error) return (
    <div className="kz29-panel p-3"><div className="kz29-empty" role="alert">
      <p className="text-sm font-semibold">Could not load insights</p>
      <p className="text-xs text-muted-foreground mt-1">Check your connection and try again.</p>
      <button onClick={() => setRetryTick(n => n + 1)} className="kz29-cta mt-3 px-5 text-sm">Retry</button>
    </div></div>
  )
  if (!data) return (
    <div className="kz29-panel p-3">
      <div className="kz29-empty">
        <Lightbulb aria-hidden="true" />
        <p className="text-sm font-semibold">No insights yet for this chat.</p>
        <p className="text-xs text-muted-foreground mt-1">Stats appear once this chat has activity.</p>
      </div>
    </div>
  )

  const stats = [
    { label: 'Messages', value: data.total_messages, icon: '💬' },
    { label: 'My Messages', value: data.my_messages, icon: '✍️' },
    { label: 'Images', value: data.images, icon: '🖼️' },
    { label: 'Videos', value: data.videos, icon: '🎬' },
    { label: 'Files', value: data.files, icon: '📄' },
    { label: 'Audio', value: data.audio, icon: '🎵' },
    { label: 'Shared Days', value: data.shared_days, icon: '📅' },
    { label: 'Total Media', value: formatBytes(data.total_media_bytes), icon: '💾' },
  ]

  return (
    <div className="kz29-panel flex flex-col h-full">
      <div className="kz29-header p-3">
        <h3 className="kz29-title">Chat Insights</h3>
      </div>
      <div className="p-3 grid grid-cols-2 gap-2">
        {stats.map(s => (
          <div key={s.label} className="kz29-stat">
            <i className="not-italic text-lg leading-none" aria-hidden="true">{s.icon}</i>
            <b>{s.value}</b>
            <span>{s.label}</span>
          </div>
        ))}
      </div>
      {data.total_messages > 0 && (
        <div className="px-3 pb-3">
          <div className="kz29-card">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-sm font-semibold">Your share of messages</p>
              <p className="text-sm font-bold tabular-nums">{Math.round((data.my_messages / data.total_messages) * 100)}%</p>
            </div>
            <div className="kz29-bar mt-2.5" aria-hidden="true">
              <i style={{ width: `${Math.min(100, (data.my_messages / data.total_messages) * 100)}%` }} />
            </div>
            <p className="text-xs text-muted-foreground mt-2 tabular-nums">{data.my_messages} of {data.total_messages} messages are yours</p>
          </div>
        </div>
      )}
      {(data.top_chatters || []).length > 0 && (
        <div className="px-3 pb-3">
          <p className="kz29-section">🏆 Top chatters</p>
          <div className="space-y-1.5">
            {data.top_chatters!.map((t, i) => {
              const top = Math.max(...data.top_chatters!.map((x) => x.count), 1)
              return (
              <div key={t.user_id} className="kz29-row flex-col items-stretch">
                <div className="flex items-center gap-2.5 min-w-0 w-full">
                  <span className="text-base w-6 text-center shrink-0" aria-hidden="true">{['🥇', '🥈', '🥉'][i] || '🏅'}</span>
                  <p className="flex-1 min-w-0 text-sm font-medium truncate">
                    {t.is_me ? 'You' : t.display_name || t.username || 'Someone'}
                  </p>
                  <span className="text-xs text-muted-foreground tabular-nums shrink-0">{t.count} msgs</span>
                </div>
                <div className="kz29-bar w-full" aria-hidden="true">
                  <i style={{ width: `${(t.count / top) * 100}%` }} />
                </div>
              </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
