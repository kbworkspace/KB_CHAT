import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Phone, Video, PhoneMissed, PhoneIncoming, PhoneOutgoing, X, Search, RotateCcw, Users,
} from 'lucide-react'
import { callsApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import {
  groupCallsByDay, normalizeCalls, recentCallPeople,
  type CallHistoryItem, type CallType, type NormalizedCall,
} from '../utils/calls'

export type CallBackTarget = {
  peerId: number
  peerName: string
  peerAvatar?: string | null
  conversationId: number | null
  type: CallType
}

type Filter = 'all' | 'missed'

function timeLabel(date: Date | null): string {
  if (!date) return ''
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function Avatar({ name, missed }: { name: string; missed?: boolean }) {
  return (
    <span className={`calls-avatar${missed ? ' calls-avatar-missed' : ''}`} aria-hidden="true">
      {name.trim()[0]?.toUpperCase() || '?'}
    </span>
  )
}

export function CallsPanel({ onClose, onCallBack }: {
  onClose: () => void
  onCallBack?: (target: CallBackTarget) => void
}) {
  const [rawCalls, setRawCalls] = useState<CallHistoryItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const [showNewCall, setShowNewCall] = useState(false)
  const meId = useAuthStore((s) => s.user?.id)
  const conversations = useChatStore((s: any) => s.conversations)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    callsApi.history()
      .then((r: any) => {
        if (r.success) setRawCalls(Array.isArray(r.data) ? r.data : [])
        else setError(r.message || 'Could not load your calls.')
      })
      .catch(() => setError('Could not load your calls. Check your connection and try again.'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(load, [load])

  const calls = useMemo(() => normalizeCalls(rawCalls, meId), [rawCalls, meId])
  const missedCount = calls.filter((c) => c.missed).length
  const query = search.trim().toLowerCase()
  const visible = calls.filter((c) => {
    if (filter === 'missed' && !c.missed) return false
    if (!query) return true
    return c.peerName.toLowerCase().includes(query) || (c.peerUsername || '').toLowerCase().includes(query)
  })
  const groups = groupCallsByDay(visible)
  const recents = recentCallPeople(calls)

  const people = useMemo(() => {
    const byId = new Map<number, CallBackTarget & { username?: string | null }>()
    for (const conv of conversations || []) {
      if (conv?.is_group) continue
      const other = (conv?.members || []).find((m: any) => m.user_id !== meId)
      if (!other?.user_id || byId.has(other.user_id)) continue
      byId.set(other.user_id, {
        peerId: other.user_id,
        peerName: other.display_name || other.username || 'Unknown',
        peerAvatar: other.avatar_url || null,
        conversationId: conv.id ?? null,
        type: 'voice',
        username: other.username || null,
      })
    }
    return [...byId.values()]
      .filter((p) => !query || p.peerName.toLowerCase().includes(query) || (p.username || '').toLowerCase().includes(query))
      .sort((a, b) => a.peerName.localeCompare(b.peerName))
  }, [conversations, meId, query])

  const startCall = (call: NormalizedCall, type: CallType) => {
    if (!onCallBack || call.peerId == null) return
    onCallBack({
      peerId: call.peerId,
      peerName: call.peerName,
      conversationId: call.conversationId,
      type,
    })
  }

  const callButtons = (call: NormalizedCall) => {
    if (!onCallBack || call.peerId == null) return null
    return (
      <span className="calls-row-actions">
        <button
          type="button"
          className="calls-icon-btn"
          aria-label={`Voice call ${call.peerName}`}
          title={`Voice call ${call.peerName}`}
          onClick={() => startCall(call, 'voice')}
        >
          <Phone className="w-5 h-5" aria-hidden="true" />
        </button>
        <button
          type="button"
          className="calls-icon-btn"
          aria-label={`Video call ${call.peerName}`}
          title={`Video call ${call.peerName}`}
          onClick={() => startCall(call, 'video')}
        >
          <Video className="w-5 h-5" aria-hidden="true" />
        </button>
      </span>
    )
  }

  return (
    <section className="calls-panel" aria-labelledby="calls-title">
      <header className="calls-head">
        <div className="calls-head-text">
          <h2 id="calls-title" className="calls-title">Calls</h2>
          <p className="calls-subtitle">
            {missedCount > 0 ? `${missedCount} missed ${missedCount === 1 ? 'call' : 'calls'} · ` : ''}
            Voice and video, in one place
          </p>
        </div>
        {onCallBack && (
          <button
            type="button"
            className="calls-new-btn"
            aria-expanded={showNewCall}
            onClick={() => setShowNewCall((v) => !v)}
          >
            <Phone className="w-4 h-4" aria-hidden="true" /> New call
          </button>
        )}
        <button type="button" aria-label="Close calls" title="Close" onClick={onClose} className="calls-close-btn">
          <X className="w-5 h-5" aria-hidden="true" />
        </button>
      </header>

      <div className="calls-toolbar">
        <label className="calls-search">
          <Search className="w-4 h-4" aria-hidden="true" />
          <span className="sr-only">Search calls and people</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search calls"
            type="search"
            autoComplete="off"
          />
          {search && (
            <button type="button" aria-label="Clear search" onClick={() => setSearch('')} className="calls-search-clear">
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </label>
        <div className="calls-segmented" role="tablist" aria-label="Call history filter">
          {(['all', 'missed'] as Filter[]).map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              className={`calls-segment${filter === value ? ' calls-segment-active' : ''}`}
              onClick={() => setFilter(value)}
            >
              {value === 'all' ? 'All' : `Missed${missedCount ? ` (${missedCount})` : ''}`}
            </button>
          ))}
        </div>
      </div>

      <div className="calls-scroll">
        {showNewCall && onCallBack && (
          <section className="calls-new" aria-labelledby="calls-new-title">
            <h3 id="calls-new-title" className="calls-section-label">
              <Users className="w-4 h-4" aria-hidden="true" /> People you chat with
            </h3>
            {people.length === 0 ? (
              <p className="calls-note">
                {query ? 'No one matches that search.' : 'Start a chat first, then you can call them from here.'}
              </p>
            ) : (
              <ul className="calls-people">
                {people.map((person) => (
                  <li key={person.peerId} className="calls-person">
                    {person.peerAvatar ? (
                      <img src={person.peerAvatar} alt="" className="calls-avatar calls-avatar-img" />
                    ) : (
                      <Avatar name={person.peerName} />
                    )}
                    <span className="calls-person-text">
                      <span className="calls-person-name">{person.peerName}</span>
                      {person.username && <span className="calls-person-meta">@{person.username}</span>}
                    </span>
                    <span className="calls-row-actions">
                      <button
                        type="button"
                        className="calls-icon-btn"
                        aria-label={`Voice call ${person.peerName}`}
                        title={`Voice call ${person.peerName}`}
                        onClick={() => onCallBack({ ...person, type: 'voice' })}
                      >
                        <Phone className="w-5 h-5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="calls-icon-btn"
                        aria-label={`Video call ${person.peerName}`}
                        title={`Video call ${person.peerName}`}
                        onClick={() => onCallBack({ ...person, type: 'video' })}
                      >
                        <Video className="w-5 h-5" aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {!loading && !error && recents.length > 0 && onCallBack && !query && filter === 'all' && (
          <section aria-labelledby="calls-recent-title">
            <h3 id="calls-recent-title" className="calls-section-label">Call again</h3>
            <div className="calls-recents" role="list" aria-label="Recent people">
              {recents.map((call) => (
                <button
                  key={`${call.peerId ?? call.peerName}-${call.id}`}
                  type="button"
                  role="listitem"
                  className="calls-recent"
                  aria-label={`${call.type === 'video' ? 'Video' : 'Voice'} call ${call.peerName} again`}
                  onClick={() => startCall(call, call.type)}
                >
                  <Avatar name={call.peerName} missed={call.missed} />
                  <span className="calls-recent-name">{call.peerName}</span>
                  <span className="calls-recent-kind">
                    {call.type === 'video' ? <Video className="w-3.5 h-3.5" aria-hidden="true" /> : <Phone className="w-3.5 h-3.5" aria-hidden="true" />}
                    {call.type === 'video' ? 'Video' : 'Voice'}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {loading ? (
          <div className="calls-skeleton" aria-busy="true" aria-label="Loading calls">
            {[0, 1, 2, 3].map((i) => <div key={i} className="calls-skeleton-row" />)}
          </div>
        ) : error ? (
          <div className="calls-empty" role="alert">
            <PhoneMissed className="w-8 h-8" aria-hidden="true" />
            <p className="calls-empty-title">Calls didn’t load</p>
            <p className="calls-empty-text">{error}</p>
            <button type="button" className="calls-retry-btn" onClick={load}>
              <RotateCcw className="w-4 h-4" aria-hidden="true" /> Try again
            </button>
          </div>
        ) : visible.length === 0 ? (
          <div className="calls-empty">
            <Phone className="w-8 h-8" aria-hidden="true" />
            <p className="calls-empty-title">
              {query ? 'No matching calls' : filter === 'missed' ? 'No missed calls' : 'No calls yet'}
            </p>
            <p className="calls-empty-text">
              {query
                ? 'Try a different name.'
                : filter === 'missed'
                  ? 'You’re all caught up.'
                  : 'Voice and video calls will appear here. Use New call to reach someone you chat with.'}
            </p>
          </div>
        ) : (
          groups.map((group) => (
            <section key={group.label} aria-label={`${group.label} calls`}>
              <h3 className="calls-section-label">{group.label}</h3>
              <ul className="calls-list">
                {group.calls.map((call) => (
                  <li key={call.id} className={`calls-row${call.missed ? ' calls-row-missed' : ''}`}>
                    <Avatar name={call.peerName} missed={call.missed} />
                    <span className="calls-row-text">
                      <span className="calls-row-name">
                        {call.peerName}
                        {call.missed && <span className="calls-missed-pill">Missed</span>}
                      </span>
                      <span className="calls-row-detail">
                        {call.missed ? (
                          <PhoneMissed className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : call.direction === 'incoming' ? (
                          <PhoneIncoming className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <PhoneOutgoing className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {call.detail}
                        {call.startedAt ? ` · ${timeLabel(call.startedAt)}` : ''}
                      </span>
                    </span>
                    {callButtons(call)}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </section>
  )
}
