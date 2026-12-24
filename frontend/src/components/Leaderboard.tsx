import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Trophy, Crown, Medal, Users, Globe, Search, MessageCircle, Heart, EyeOff, Info, ArrowLeft, X } from 'lucide-react'
import { usersApi } from '../services/api'
import './phase32-leaderboard.css'
import './phase32-panels.css'
import './phase34-panels.css'
import { useEscapeKey } from '../hooks/useDismiss'

/**
 * Phase 32 Leaderboard.
 * Real counts only (backend app/api/users.py get_leaderboard):
 *  - Messages: non-deleted, non-system messages sent in the period.
 *  - Reactions: reactions other people left on your messages in the
 *    period (self-reactions never count).
 * Periods are UTC (weekly = Mon–Mon). Ties share a rank. Hidden
 * (opted-out) and blocked users never appear; presence/avatar are
 * privacy-masked server-side, so an online dot here means the user
 * allows you to see it. No last-seen is shown on this screen.
 */

type Scope = 'global' | 'friends'
type Period = 'weekly' | 'monthly' | 'all'
type Category = 'messages' | 'reactions'

interface LeaderboardUser {
  rank: number
  user_id: number
  username: string
  display_name: string
  avatar_url: string | null
  is_online: boolean
  message_count: number
  reaction_count?: number
  count?: number
  is_current_user: boolean
}

interface LeaderboardData {
  users: LeaderboardUser[]
  me?: { rank: number | null; message_count: number; reaction_count: number; count: number; hidden: boolean }
  total_ranked?: number
  period_start?: string | null
  period_end?: string | null
  week_end?: string
}

const PERIODS: { id: Period; label: string }[] = [
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'all', label: 'All time' },
]
const CATEGORIES: { id: Category; label: string }[] = [
  { id: 'messages', label: 'Messages' },
  { id: 'reactions', label: 'Reactions' },
]

function initials(u: LeaderboardUser) {
  return (u.display_name?.trim()?.[0] || u.username?.[0] || '?').toUpperCase()
}

function Avatar({ u, size }: { u: LeaderboardUser; size: number }) {
  return (
    <span className="kz32-lb-avatar shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      {u.avatar_url
        ? <img src={u.avatar_url} alt="" style={{ width: '100%', height: '100%' }} />
        : <span style={{ width: '100%', height: '100%', fontSize: Math.round(size * 0.38) }}>{initials(u)}</span>}
    </span>
  )
}

export function Leaderboard({ onClose }: { onClose: () => void }) {
  const [scope, setScope] = useState<Scope>('global')
  const [period, setPeriod] = useState<Period>('weekly')
  const [category, setCategory] = useState<Category>('messages')
  const [data, setData] = useState<LeaderboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [query, setQuery] = useState('')
  const [hideBusy, setHideBusy] = useState(false)
  const [hideError, setHideError] = useState<string | null>(null)
  const [showHow, setShowHow] = useState(false)
  const reqRef = useRef(0)

  const loadData = useCallback(async () => {
    const req = ++reqRef.current
    setLoading(true)
    setLoadError(false)
    try {
      const res = await usersApi.leaderboard(scope, period, category)
      if (req !== reqRef.current) return
      if (res?.success) setData(res.data)
      else { setData(null); setLoadError(true) }
    } catch {
      if (req !== reqRef.current) return
      setData(null)
      setLoadError(true)
    } finally {
      if (req === reqRef.current) setLoading(false)
    }
  }, [scope, period, category])

  useEffect(() => { void loadData() }, [loadData])

  const users = data?.users ?? []
  const me = data?.me
  const countOf = (u: LeaderboardUser) =>
    u.count ?? (category === 'reactions' ? (u.reaction_count ?? 0) : u.message_count)
  const unit = category === 'reactions' ? 'reactions received' : 'messages'
  const periodWord = period === 'weekly' ? 'this week' : period === 'monthly' ? 'this month' : 'all time'

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return users
    return users.filter(u =>
      (u.display_name || '').toLowerCase().includes(q) || u.username.toLowerCase().includes(q))
  }, [users, query])

  const searching = query.trim().length > 0
  // Phase 34.1 tie honesty: derive display rank from real counts
  // (competition ranking) so equal counts always share a rank and
  // carry a visible "Tied" label, even if a payload ranks them apart.
  const countFreq = new Map<number, number>()
  users.forEach(u => countFreq.set(countOf(u), (countFreq.get(countOf(u)) || 0) + 1))
  const displayRank = (u: LeaderboardUser) => 1 + users.filter(o => countOf(o) > countOf(u)).length
  const isTied = (u: LeaderboardUser) => (countFreq.get(countOf(u)) || 0) > 1
  // Phase 34: a podium implies a strict 1-2-3. When the top is tied
  // (ranks 1,1,3 or 1,2,2) the plinths/crowns misread as an ordering
  // that does not exist, so tied tops render as honest ranked rows.
  const distinctTop3 = users.length >= 3 && displayRank(users[0]) === 1 && displayRank(users[1]) === 2 && displayRank(users[2]) === 3
  const podium = !searching && distinctTop3 ? [users[1], users[0], users[2]] : []
  const listUsers = searching ? filtered : users.slice(podium.length ? 3 : 0)
  // Real gap to the person directly above me, only when both counts are
  // in the loaded list (never estimated from rank alone).
  const myIndex = users.findIndex(u => u.is_current_user)
  const gapToNext = myIndex > 0 && me && !me.hidden
    ? { need: countOf(users[myIndex - 1]) - countOf(users[myIndex]) + 1, rank: users[myIndex - 1].rank }
    : null
  // Escape closes the topmost inner layer first (search, then How),
  // never the whole panel while an inner layer is open.
  useEscapeKey(() => { if (searching) setQuery(''); else setShowHow(false) }, searching || showHow)

  const toggleHidden = async () => {
    if (!me || hideBusy) return
    setHideBusy(true)
    setHideError(null)
    try {
      const res = await usersApi.setLeaderboardHidden(!me.hidden)
      if (!res?.success) throw new Error('failed')
      await loadData()
    } catch {
      setHideError('Could not update — check your connection and try again.')
    } finally {
      setHideBusy(false)
    }
  }

  const periodEndLabel = (() => {
    const end = data?.period_end || (period === 'weekly' ? data?.week_end : null)
    if (!end) return null
    const d = new Date(end)
    if (Number.isNaN(d.getTime())) return null
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  })()

  const tabs = <T extends string>(
    label: string,
    options: { id: T; label: string; icon?: React.ReactNode }[],
    value: T,
    set: (v: T) => void,
  ) => (
    <div role="tablist" aria-label={label} className="flex gap-1 p-1 rounded-full border border-border" style={{ background: 'var(--kz-tile)' }}>
      {options.map(o => (
        <button
          key={o.id}
          role="tab"
          aria-selected={value === o.id}
          onClick={() => set(o.id)}
          className="kz32-lb-tab"
        >
          {o.icon}{o.label}
        </button>
      ))}
    </div>
  )

  return (
    <div className="kz34-lb" role="dialog" aria-label="Leaderboard">
      <div className="kz34-lb-header">
        <button onClick={onClose} aria-label="Back" className="w-11 h-11 shrink-0 flex items-center justify-center rounded-lg hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors">
          <ArrowLeft className="w-5 h-5" aria-hidden="true" />
        </button>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <Trophy className="w-5 h-5 shrink-0" style={{ color: 'var(--kz-gold)' }} aria-hidden="true" />
          <h1 className="text-lg font-semibold truncate">Leaderboard</h1>
        </div>
        {periodEndLabel && (
          <span className="text-xs text-muted-foreground shrink-0">Resets {periodEndLabel} (UTC)</span>
        )}
        <button
          onClick={() => setShowHow(v => !v)}
          aria-expanded={showHow}
          aria-label="How ranking works"
          className="kz32-icon-btn"
        >
          <Info aria-hidden="true" />
        </button>
      </div>

      <div className="kz34-lb-controls">
        {tabs('Period', PERIODS, period, setPeriod)}
        <div className="kz32-lb-filter-row">
          <div className="kz32-lb-filter-group">
            {tabs('Scope', [
              { id: 'global' as Scope, label: 'Global', icon: <Globe className="w-4 h-4" aria-hidden="true" /> },
              { id: 'friends' as Scope, label: 'Friends', icon: <Users className="w-4 h-4" aria-hidden="true" /> },
            ], scope, setScope)}
          </div>
          <div className="kz32-lb-filter-group">
            {tabs('Category', [
              { id: 'messages' as Category, label: 'Messages', icon: <MessageCircle className="w-4 h-4" aria-hidden="true" /> },
              { id: 'reactions' as Category, label: 'Reactions', icon: <Heart className="w-4 h-4" aria-hidden="true" /> },
            ], category, setCategory)}
          </div>
        </div>
        <div className="kz32-search">
          <Search aria-hidden="true" />
          <input
            aria-label="Search leaderboard"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search name or @username"
            type="text"
            inputMode="search"
            autoComplete="off"
          />
          {query && (
            <button type="button" aria-label="Clear leaderboard search" onClick={() => setQuery('')} className="kz342-search-clear">
              <X aria-hidden="true" />
            </button>
          )}
        </div>
        {searching && !loading && !loadError && (
          <p className="kz34-result-note" role="status">
            {filtered.length} match{filtered.length === 1 ? '' : 'es'} in the ranked list
          </p>
        )}
      </div>

      <div className="kz34-lb-scroll" aria-live="polite">
        <div className="kz34-lb-inner">
          {showHow && (
            <div className="kz34-lb-how">
              <p className="text-sm font-semibold mb-1">How ranking works</p>
              <p>
            {category === 'messages'
              ? 'Ranked by real messages sent in the period. Deleted and system messages do not count.'
              : 'Ranked by reactions other people left on your messages in the period. Reacting to your own message does not count.'}
            {' '}Weekly runs Monday to Monday (UTC), monthly is the calendar month.
            Equal counts share a rank. Friends means people you share a chat with.
            Online dots and photos follow each person&apos;s privacy settings.
            Anyone can hide themselves below — hidden people never appear here.
              </p>
            </div>
          )}
          {loading ? (
            <div className="space-y-2" role="status" aria-label="Loading leaderboard">
              {[0, 1, 2, 3].map(i => <div key={i} className="kz29-skeleton h-[60px]" aria-hidden="true" />)}
            </div>
          ) : loadError ? (
            <div className="kz29-empty" role="alert">
              <Trophy className="w-8 h-8" aria-hidden="true" />
              <p className="text-sm font-semibold">Could not load the leaderboard</p>
              <p className="text-xs text-muted-foreground mt-1">Check your connection and try again.</p>
              <button onClick={() => void loadData()} className="kz29-cta mt-3 px-5 text-sm min-h-[44px]">Retry</button>
            </div>
          ) : users.length === 0 ? (
            <div className="kz29-empty">
              <Trophy className="w-8 h-8" aria-hidden="true" />
              <p className="text-sm font-semibold">No one ranked yet {periodWord}</p>
              <p className="text-xs text-muted-foreground mt-1">
                {me?.hidden
                  ? 'You are hidden from the leaderboard. Turn off “Hide me” below to appear.'
                  : scope === 'friends'
                    ? `No ${unit} from your friends ${periodWord} yet — send the first one.`
                    : `No ${unit} ${periodWord} yet — send the first one.`}
              </p>
            </div>
          ) : searching && filtered.length === 0 ? (
            <div className="kz29-empty">
              <Search className="w-8 h-8" aria-hidden="true" />
              <p className="text-sm font-semibold">No match for “{query.trim()}”</p>
              <p className="text-xs text-muted-foreground mt-1">Search covers the ranked list shown here.</p>
              <button onClick={() => setQuery('')} className="kz29-cta mt-3 px-5 text-sm min-h-[44px]">Clear search</button>
            </div>
          ) : (
            <>
              {podium.length === 3 && (
                <section aria-label="Top 3" className="kz32-lb-podium mb-4">
                  <div className="flex items-end gap-2">
                    {podium.map(u => (
                      <div key={u.user_id} className="kz32-lb-step">
                        {u.rank === 1
                          ? <Crown className="w-6 h-6 mb-1" style={{ color: 'var(--kz-gold)' }} aria-hidden="true" />
                          : <Medal className="w-5 h-5 mb-1 text-muted-foreground" aria-hidden="true" />}
                        <Avatar u={u} size={u.rank === 1 ? 76 : 60} />
                        <p className="text-sm font-semibold truncate max-w-full mt-2">
                          {u.display_name || u.username}{u.is_current_user ? ' (you)' : ''}
                        </p>
                        <p className="text-xs text-muted-foreground truncate max-w-full">@{u.username}</p>
                        <p className="text-sm font-bold" style={{ color: 'var(--kz-gold-2)' }}>
                          {countOf(u)} <span className="text-[11px] font-medium text-muted-foreground">{category === 'reactions' ? 'reactions' : 'messages'}</span>
                        </p>
                        <div className={`kz32-lb-plinth kz32-lb-plinth-${u.rank}`} aria-label={`Rank ${u.rank}`}>{u.rank}</div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
              {podium.length === 3 && listUsers.length > 0 && <p className="kz32-section">Everyone else</p>}
              {!searching && podium.length === 0 && users.length > 0 && (
                <p className="kz32-section">{users[1] && countOf(users[0]) === countOf(users[1]) ? 'Tied at the top' : 'Ranked'}</p>
              )}
              <ol className="space-y-2" aria-label={`Leaderboard, ${unit} ${periodWord}`}>
                {listUsers.map(u => (
                  <li key={u.user_id} className="kz32-lb-row" data-me={u.is_current_user || undefined}>
                    <span className="w-11 shrink-0 text-center" aria-label={`Rank ${displayRank(u)}${isTied(u) ? ', tied' : ''}`}>
                      {displayRank(u) <= 3 && (displayRank(u) === 1
                        ? <Crown className="w-5 h-5 mx-auto" style={{ color: 'var(--kz-gold)' }} aria-hidden="true" />
                        : <Medal className="w-5 h-5 mx-auto text-muted-foreground" aria-hidden="true" />)}
                      <span className="kz34-lb-ranknum block">#{displayRank(u)}</span>
                    </span>
                    <span className="relative shrink-0">
                      <Avatar u={u} size={44} />
                      {u.is_online && (
                        <span className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-green-500 border-2" style={{ borderColor: 'var(--bg-primary)' }} role="img" aria-label="Online" />
                      )}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium truncate">
                        {u.display_name || u.username}{u.is_current_user ? ' (you)' : ''}{isTied(u) && <span className="kz341-tie">Tied</span>}
                      </span>
                      <span className="block text-xs text-muted-foreground truncate">@{u.username}</span>
                    </span>
                    <span className="text-right shrink-0">
                      <span className="block text-base font-bold">{countOf(u)}</span>
                      <span className="block text-[11px] text-muted-foreground">{unit}</span>
                    </span>
                  </li>
                ))}
              </ol>
              {typeof data?.total_ranked === 'number' && data.total_ranked > users.length && (
                <p className="text-xs text-muted-foreground text-center mt-3">
                  Showing top {users.length} of {data.total_ranked} ranked
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {/* Pinned your-rank + opt-out footer */}
      {me && !loading && !loadError && (
        <div className="kz34-lb-footer">
          <div style={{ maxWidth: 640, margin: '0 auto' }}>
            <div className="flex items-center gap-3 min-h-[52px]">
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold truncate">
                  {me.hidden
                    ? 'You are hidden from the leaderboard'
                    : me.rank
                      ? `Your rank: #${me.rank}${data?.total_ranked ? ` of ${data.total_ranked}` : ''}`
                      : `Not ranked yet ${periodWord}`}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {me.count} {unit} {periodWord}
                  {me.hidden ? ' · only you can see this' : ''}
                  {gapToNext && gapToNext.need > 0
                    ? ` · ${gapToNext.need} more to reach #${gapToNext.rank}`
                    : ''}
                </span>
              </span>
              <span className="flex items-center gap-2 shrink-0">
                <EyeOff className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
                <span id="kz32-hide-label" className="text-sm font-medium">Hide me</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={me.hidden}
                  aria-labelledby="kz32-hide-label"
                  disabled={hideBusy}
                  onClick={() => void toggleHidden()}
                  className="kz32-lb-switch"
                />
              </span>
            </div>
            {hideError && <p role="alert" className="text-xs text-destructive pb-1">{hideError}</p>}
          </div>
        </div>
      )}
    </div>
  )
}
