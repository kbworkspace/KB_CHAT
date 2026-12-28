import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, MessageSquarePlus, Search, Users, X } from 'lucide-react'
import { usersApi } from '../services/api'
import { useDebounce } from '../hooks/useDebounce'
import { useEscapeKey } from '../hooks/useDismiss'
import { useToastStore } from '../store/toast'
import { initials } from '../utils/format'
import './phase39.css'

/**
 * Phase 39: premium New chat / New group sheet. Replaces the inline
 * UserSearch + new-group block that used to expand inside ChatSidebar;
 * the chat home list itself is untouched. Search is debounced against
 * usersApi.search; with no query it shows recent people derived from
 * the existing 1:1 conversations (recent first). Group extras
 * (description, icon, only_admins_can_send) ride along in the create
 * payload — convApi.create takes `data: any` and GroupPanel already
 * writes description / only_admins_can_send / avatar_url, so the
 * fields are passed through rather than preview-only.
 */

export type NewChatTab = 'chat' | 'group'

export interface SheetPerson {
  id: number
  display_name?: string
  username?: string
  avatar_url?: string | null
  is_online?: boolean
  about?: string | null
  status?: string | null
}

export interface CreateGroupData {
  title: string
  member_ids: number[]
  description?: string
  icon?: string
  only_admins_can_send: boolean
}

export const GROUP_ICONS = ['🕊️', '✨', '🚀', '🎉', '📚', '🎮', '💼', '❤️', '🌙', '🔥']

/** People from existing 1:1 conversations, most recent first, deduped. */
export function deriveRecentPeople(conversations: any[], currentUserId?: number | null, limit = 20): SheetPerson[] {
  const rows = (Array.isArray(conversations) ? conversations : [])
    .filter((c: any) => c && !c.is_group)
    .map((c: any) => {
      const other = (c.members || []).find((m: any) => m && (m.user_id ?? m.id) !== currentUserId)
      if (!other) return null
      const when = Date.parse(c.last_message?.created_at || c.updated_at || c.created_at || '') || 0
      return {
        when,
        person: {
          id: other.user_id ?? other.id,
          display_name: other.display_name || c.title || other.username,
          username: other.username,
          avatar_url: other.avatar_url || c.avatar_url || null,
          is_online: !!other.is_online,
          about: other.about || null,
        } as SheetPerson,
      }
    })
    .filter(Boolean) as { when: number; person: SheetPerson }[]
  rows.sort((a, b) => b.when - a.when)
  const seen = new Set<number>()
  const out: SheetPerson[] = []
  for (const r of rows) {
    if (seen.has(r.person.id)) continue
    seen.add(r.person.id)
    out.push(r.person)
    if (out.length >= limit) break
  }
  return out
}

export function canCreateGroup(name: string, members: SheetPerson[]): boolean {
  return name.trim().length > 0 && members.length >= 1
}

export function buildGroupPayload(args: {
  name: string
  members: SheetPerson[]
  description?: string
  icon?: string
  onlyAdminsCanSend: boolean
}): CreateGroupData {
  const payload: CreateGroupData = {
    title: args.name.trim(),
    member_ids: args.members.map((m) => m.id),
    only_admins_can_send: args.onlyAdminsCanSend,
  }
  const desc = (args.description || '').trim()
  if (desc) payload.description = desc
  if (args.icon) payload.icon = args.icon
  return payload
}

export function toggleMember(members: SheetPerson[], person: SheetPerson): SheetPerson[] {
  return members.some((m) => m.id === person.id)
    ? members.filter((m) => m.id !== person.id)
    : [...members, person]
}

const GRADIENTS = [
  'linear-gradient(135deg,#6366f1,#8b5cf6)',
  'linear-gradient(135deg,#ec4899,#8b5cf6)',
  'linear-gradient(135deg,#06b6d4,#3b82f6)',
  'linear-gradient(135deg,#f43f5e,#ec4899)',
  'linear-gradient(135deg,#f59e0b,#ef4444)',
  'linear-gradient(135deg,#10b981,#06b6d4)',
]

function PersonRow({
  person, checked, onPick,
}: {
  person: SheetPerson
  /** undefined = plain chat row; boolean = group multi-select row. */
  checked?: boolean
  onPick: (p: SheetPerson) => void
}) {
  const name = person.display_name || person.username || 'Someone'
  const sub = person.about || person.status || ''
  return (
    <button
      type="button"
      className="kz39-row"
      role={checked === undefined ? undefined : 'checkbox'}
      aria-checked={checked}
      aria-label={checked === undefined ? `Chat with ${name}` : `${checked ? 'Remove' : 'Add'} ${name}`}
      onClick={() => onPick(person)}
    >
      <span className="kz39-avatar" style={{ background: person.avatar_url ? 'none' : GRADIENTS[Math.abs(person.id) % GRADIENTS.length] }} aria-hidden="true">
        {person.avatar_url
          ? <img src={person.avatar_url} alt="" loading="lazy" decoding="async" />
          : initials(name)}
        {person.is_online && <span className="kz39-dot" />}
      </span>
      <span className="kz39-row-main">
        <span className="kz39-row-name">{name}</span>
        <span className="kz39-row-sub">
          {person.is_online
            ? <span className="kz39-online">Online</span>
            : sub || (person.username ? `@${person.username}` : '')}
          {person.is_online && person.username ? ` · @${person.username}` : ''}
          {!person.is_online && sub && person.username ? ` · @${person.username}` : ''}
        </span>
      </span>
      {checked !== undefined && (
        <span className="kz39-check" aria-hidden="true"><Check className="w-4 h-4" /></span>
      )}
    </button>
  )
}

export function NewChatSheet({
  open,
  initialTab,
  conversations,
  currentUserId,
  onClose,
  onStartChat,
  onCreateGroup,
}: {
  open: boolean
  initialTab: NewChatTab
  conversations: any[]
  currentUserId?: number | null
  onClose: () => void
  /** Resolve true when the chat opened (parent closes the sheet). */
  onStartChat: (person: SheetPerson) => Promise<boolean>
  /** Resolve true when the group was created (parent closes the sheet). */
  onCreateGroup: (data: CreateGroupData) => Promise<boolean>
}) {
  const [tab, setTab] = useState<NewChatTab>(initialTab)
  const [query, setQuery] = useState('')
  const debounced = useDebounce(query.trim(), 300)
  const [results, setResults] = useState<SheetPerson[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState(false)
  const [retryTick, setRetryTick] = useState(0)
  const [startingId, setStartingId] = useState<number | null>(null)

  const [groupName, setGroupName] = useState('')
  const [members, setMembers] = useState<SheetPerson[]>([])
  const [icon, setIcon] = useState(GROUP_ICONS[0])
  const [description, setDescription] = useState('')
  const [onlyAdmins, setOnlyAdmins] = useState(false)
  const [creating, setCreating] = useState(false)

  const searchRef = useRef<HTMLInputElement>(null)
  const toast = useToastStore((s) => s.push)

  useEscapeKey(onClose, open)

  // Fresh sheet each open, on the tab the entry point asked for.
  useEffect(() => {
    if (!open) return
    setTab(initialTab)
    setQuery('')
    setResults([])
    setSearchError(false)
    setStartingId(null)
    setGroupName('')
    setMembers([])
    setIcon(GROUP_ICONS[0])
    setDescription('')
    setOnlyAdmins(false)
    setCreating(false)
    const t = setTimeout(() => searchRef.current?.focus(), 60)
    return () => clearTimeout(t)
  }, [open, initialTab])

  useEffect(() => {
    if (!open || !debounced) { setResults([]); setSearching(false); setSearchError(false); return }
    const ctrl = new AbortController()
    setSearching(true)
    setSearchError(false)
    usersApi.search(debounced, ctrl.signal).then((res: any) => {
      if (ctrl.signal.aborted) return
      if (res?.success) setResults(Array.isArray(res.data) ? res.data : [])
      else { setResults([]); setSearchError(true) }
    }).catch((e: any) => {
      if (ctrl.signal.aborted || e?.code === 'ERR_CANCELED') return
      setResults([])
      setSearchError(true)
    }).finally(() => { if (!ctrl.signal.aborted) setSearching(false) })
    return () => ctrl.abort()
  }, [open, debounced, retryTick])

  const recent = useMemo(
    () => deriveRecentPeople(conversations, currentUserId),
    [conversations, currentUserId],
  )

  if (!open) return null

  const startChat = async (person: SheetPerson) => {
    if (startingId != null) return
    setStartingId(person.id)
    try {
      const ok = await onStartChat(person)
      if (!ok) toast('Could not start the chat — try again.', 'error')
    } catch {
      toast('Could not start the chat — try again.', 'error')
    } finally {
      setStartingId(null)
    }
  }

  const createGroup = async () => {
    if (!canCreateGroup(groupName, members) || creating) return
    setCreating(true)
    try {
      const ok = await onCreateGroup(buildGroupPayload({
        name: groupName, members, description, icon, onlyAdminsCanSend: onlyAdmins,
      }))
      if (!ok) toast('Could not create the group — try again.', 'error')
    } catch {
      toast('Could not create the group — try again.', 'error')
    } finally {
      setCreating(false)
    }
  }

  const peopleList = (mode: 'chat' | 'group') => {
    const pick = mode === 'chat'
      ? (p: SheetPerson) => void startChat(p)
      : (p: SheetPerson) => setMembers((m) => toggleMember(m, p))
    const checkedFor = (p: SheetPerson) =>
      mode === 'group' ? members.some((m) => m.id === p.id) : undefined

    if (debounced) {
      if (searching) return (
        <div aria-label="Searching people" role="status">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="kz39-skel" aria-hidden="true">
              <span className="kz39-skel-a" />
              <span className="kz39-skel-lines"><span className="kz39-skel-l" style={{ display: 'block', width: '46%' }} /><span className="kz39-skel-l" style={{ display: 'block' }} /></span>
            </div>
          ))}
        </div>
      )
      if (searchError) return (
        <div className="kz39-empty" role="alert">
          <b>Search didn&apos;t work</b>
          Check your connection and try again.
          <br />
          <button type="button" className="kz39-retry" onClick={() => setRetryTick((n) => n + 1)}>Retry</button>
        </div>
      )
      if (results.length === 0) return (
        <div className="kz39-empty">
          <b>No one found for “{debounced}”</b>
          Try a name or @username.
        </div>
      )
      return (
        <>
          <p className="kz39-section">People</p>
          {results.map((p) => <PersonRow key={p.id} person={p} checked={checkedFor(p)} onPick={pick} />)}
        </>
      )
    }
    if (recent.length === 0) return (
      <div className="kz39-empty">
        <b>{mode === 'chat' ? 'Start a conversation' : 'Add people to your group'}</b>
        Search by name or @username above.
      </div>
    )
    return (
      <>
        <p className="kz39-section">Recent</p>
        {recent.map((p) => <PersonRow key={p.id} person={p} checked={checkedFor(p)} onPick={pick} />)}
      </>
    )
  }

  return (
    <div className="kz39-scrim" onClick={onClose}>
      <div
        className="kz39-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={tab === 'chat' ? 'New chat' : 'New group'}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="kz39-grab" aria-hidden="true" />
        <div className="kz39-head">
          <h2 className="kz39-title">{tab === 'chat' ? 'New chat' : 'New group'}</h2>
          <button type="button" className="kz39-close" onClick={onClose} aria-label="Close">
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="kz39-tabs" role="tablist" aria-label="New chat or group">
          <button type="button" role="tab" aria-selected={tab === 'chat'} className="kz39-tab" onClick={() => setTab('chat')}>
            <MessageSquarePlus className="w-4 h-4" aria-hidden="true" /> New chat
          </button>
          <button type="button" role="tab" aria-selected={tab === 'group'} className="kz39-tab" onClick={() => setTab('group')}>
            <Users className="w-4 h-4" aria-hidden="true" /> New group
          </button>
        </div>

        <div className="kz39-search">
          <Search className="w-4 h-4" aria-hidden="true" />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tab === 'chat' ? 'Search people…' : 'Search people to add…'}
            aria-label="Search people by name or username"
            autoComplete="off"
          />
          {query && (
            <button type="button" className="kz39-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {tab === 'chat' ? (
          <div className="kz39-body">{peopleList('chat')}</div>
        ) : (
          <>
            <div className="kz39-body">
              <div className="kz39-group-preview" aria-hidden="true">
                <span className="kz39-avatar">{icon}</span>
                <span style={{ minWidth: 0 }}>
                  <span className="kz39-group-preview-name" style={{ display: 'block' }}>{groupName.trim() || 'Your group'}</span>
                  <span className="kz39-group-preview-sub">
                    {members.length === 0 ? 'Add at least one person' : `${members.length + 1} members including you`}
                    {onlyAdmins ? ' · only admins can send' : ''}
                  </span>
                </span>
              </div>

              <div className="kz39-field">
                <label className="kz39-label" htmlFor="kz39-group-name">Group name</label>
                <input
                  id="kz39-group-name"
                  className="kz39-input"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="e.g. Weekend plans"
                  maxLength={80}
                />
              </div>

              <div className="kz39-field">
                <span className="kz39-label" id="kz39-icon-label">Group icon</span>
                <div className="kz39-icons" role="group" aria-labelledby="kz39-icon-label">
                  {GROUP_ICONS.map((e) => (
                    <button
                      key={e}
                      type="button"
                      className="kz39-icon-btn"
                      aria-pressed={icon === e}
                      aria-label={`Group icon ${e}`}
                      onClick={() => setIcon(e)}
                    >{e}</button>
                  ))}
                </div>
              </div>

              <div className="kz39-field">
                <label className="kz39-label" htmlFor="kz39-group-desc">Description <span style={{ fontWeight: 500 }}>(optional)</span></label>
                <textarea
                  id="kz39-group-desc"
                  className="kz39-textarea"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What is this group about?"
                  rows={2}
                  maxLength={300}
                />
              </div>

              <div className="kz39-field">
                <span className="kz39-label" id="kz39-perm-label">Who can send messages</span>
                <div className="kz39-perm" role="group" aria-labelledby="kz39-perm-label">
                  <button type="button" aria-pressed={!onlyAdmins} onClick={() => setOnlyAdmins(false)}>Everyone</button>
                  <button type="button" aria-pressed={onlyAdmins} onClick={() => setOnlyAdmins(true)}>Admins only</button>
                </div>
                <p className="kz39-perm-note">
                  {onlyAdmins
                    ? 'Only admins can send messages. Everyone else can read and react — you can change this later in group settings.'
                    : 'Everyone in the group can send messages. You can change this later in group settings.'}
                </p>
              </div>

              <div className="kz39-chips" aria-label="Selected members">
                {members.map((m) => (
                  <span key={m.id} className="kz39-chip">
                    <span>{m.display_name || m.username}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${m.display_name || m.username || 'member'}`}
                      onClick={() => setMembers((list) => toggleMember(list, m))}
                    ><X className="w-4 h-4" aria-hidden="true" /></button>
                  </span>
                ))}
              </div>

              {peopleList('group')}
            </div>
            <div className="kz39-foot">
              <button
                type="button"
                className="kz39-create"
                disabled={!canCreateGroup(groupName, members) || creating}
                aria-busy={creating}
                onClick={() => void createGroup()}
              >
                {creating
                  ? <><span className="kz39-spin" aria-hidden="true" /> Creating group…</>
                  : members.length > 0
                    ? `Create group · ${members.length + 1} members`
                    : 'Create group'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
