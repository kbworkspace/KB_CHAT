import { useEffect, useMemo, useState } from 'react'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import { ConversationList } from './ConversationList'
import { UserSearch } from './UserSearch'
import { StatusPanel } from './StatusPanel'
import { ContactsPanel } from './ContactsPanel'
import { SavedMessagesPanel } from './SavedMessagesPanel'
import { CallsPanel } from './CallsPanel'
import { BroadcastPanel } from './BroadcastPanel'
import { CommunitiesPanel } from './CommunitiesPanel'
import { ChannelsPanel } from './ChannelsPanel'
import { MemoriesPanel } from './MemoriesPanel'
import { CatchUpPanel } from './CatchUpPanel'
import { PredictionsPanel } from './PredictionsPanel'
import { convApi } from '../services/api'
import { Plus, Search, Settings, UserPlus, Users, Trophy, MoreVertical, Bell, Bookmark, Star, Lock, Megaphone } from 'lucide-react'
import { useLockStore } from '../store/lock'

type SidebarTab = 'chats' | 'groups' | 'calls' | 'contacts' | 'saved'

export function ChatSidebar({
  onSelect,
  onStatusViewer,
  onMobileViewChange,
  onMute,
  activeTab,
  onTabChange,
  onProfile,
  onLeaderboard,
  onNotifications,
  onSaved,
  onReminders,
  onHighlights,
  onSettings,
  onSearch,
}: {
  onSelect: (id: number) => void
  onStatusViewer: (statuses: any[], idx: number) => void
  onMobileViewChange: (view: 'list' | 'chat') => void
  onMute?: () => void
  activeTab: SidebarTab
  onTabChange: (tab: SidebarTab) => void
  onProfile?: () => void
  onLeaderboard?: () => void
  onNotifications?: () => void
  onSaved?: () => void
  onReminders?: () => void
  onHighlights?: () => void
  onSettings?: () => void
  onSearch?: () => void
}) {
  const { user } = useAuthStore()
  // Selective subscriptions (see ChatView): whole-store subs re-render on
  // every typing tick and every message anywhere.
  const conversations = useChatStore((s: any) => s.conversations)
  const currentConversationId = useChatStore((s: any) => s.currentConversationId)
  const typingUsers = useChatStore((s: any) => s.typingUsers)
  const loadingConvs = useChatStore((s: any) => s.loadingConvs)
  const fetchConversations = useChatStore((s: any) => s.fetchConversations)
  const setCurrent = useChatStore((s: any) => s.setCurrent)
  const fetchMessages = useChatStore((s: any) => s.fetchMessages)

  const [search, setSearch] = useState('')
  const [showUserSearch, setShowUserSearch] = useState(false)
  const [showContacts, setShowContacts] = useState(false)
  const [showSaved, setShowSaved] = useState(false)
  const [showCalls, setShowCalls] = useState(false)
  const [showBroadcasts, setShowBroadcasts] = useState(false)
  const [showCommunities, setShowCommunities] = useState(false)
  const [showChannels, setShowChannels] = useState(false)
  const [showMemories, setShowMemories] = useState(false)
  const [showCatchUp, setShowCatchUp] = useState(false)
  const [showPredictions, setShowPredictions] = useState(false)
  const [shareContact, setShareContact] = useState<any | null>(null)
  const [showNewGroup, setShowNewGroup] = useState(false)
  const [groupTitle, setGroupTitle] = useState('')
  const [groupMembers, setGroupMembers] = useState<any[]>([])
  const [showMenu, setShowMenu] = useState(false)
  const lockEnabled = useLockStore((s) => s.enabled)
  const lockNow = useLockStore((s) => s.lock)
  const closeMenu = () => setShowMenu(false)
  const menuFire = (fn?: () => void) => () => { closeMenu(); fn?.() }

  // Opened from anywhere (sidebar menu, command palette) via 'kb:new-group'.
  useEffect(() => {
    const open = () => setShowNewGroup(true)
    window.addEventListener('kb:new-group', open)
    return () => window.removeEventListener('kb:new-group', open)
  }, [])

  // Broadcasts lived only in the mobile overflow menu; desktop reaches them
  // through the welcome header button and the command palette, both of which
  // dispatch 'kb:open-broadcasts'.
  useEffect(() => {
    const open = () => setShowBroadcasts(true)
    window.addEventListener('kb:open-broadcasts', open)
    return () => window.removeEventListener('kb:open-broadcasts', open)
  }, [])

  const typingMap = typingUsers

  const filteredByTab = useMemo(() => {
    let base = conversations
    if (activeTab === 'groups') base = base.filter((c: any) => c.is_group)
    if (search) {
      const s = search.toLowerCase()
      base = base.filter((c: any) =>
        (c.title || '').toLowerCase().includes(s) ||
        c.last_message?.content?.toLowerCase().includes(s)
      )
    }
    return base
  }, [conversations, activeTab, search])

  const handleSelect = async (id: number) => {
    onSelect(id)
    setShowContacts(false)
    setShowSaved(false)
    setShowCalls(false)
    setShowUserSearch(false)
    onMobileViewChange('chat')
  }

  const handleStartChat = async (targetUser: any) => {
    try {
      const res = await convApi.create({ participant_id: targetUser.id })
      if (res.success) {
        await fetchConversations()
        setCurrent(res.data.id)
        fetchMessages(res.data.id)
        setShowUserSearch(false)
        setShowContacts(false)
        onTabChange('chats')
        onMobileViewChange('chat')
      }
    } catch (e: any) {
      console.error(e)
    }
  }

  const handleCreateGroup = async () => {
    if (!groupTitle.trim() || groupMembers.length === 0) return
    try {
      const res = await convApi.create({
        is_group: true,
        title: groupTitle,
        member_ids: groupMembers.map((m: any) => m.id)
      })
      if (res.success) {
        await fetchConversations()
        setCurrent(res.data.id)
        fetchMessages(res.data.id)
        setShowNewGroup(false)
        setGroupTitle('')
        setGroupMembers([])
      }
    } catch (e: any) {
      console.error(e)
    }
  }

  const handlePin = async (id: number) => {
    try { await convApi.pin(id); fetchConversations() } catch {}
  }

  const handleArchive = async (id: number) => {
    try { await convApi.archive(id); fetchConversations() } catch {}
  }

  return (
    <div className="conv-panel col-12 col-lg-4 col-xl-3">
      {/* Mobile Header */}
      <div className="mobile-header" style={{ background: 'rgba(6,6,14,0.92)', backdropFilter: 'blur(40px) saturate(200%)', WebkitBackdropFilter: 'blur(40px) saturate(200%)', borderBottom: '1px solid rgba(255,255,255,0.06)', boxShadow: '0 4px 24px rgba(0,0,0,0.4), inset 0 1px 0 rgba(255,255,255,0.04)' }}>
        <h1 className="mobile-header-title gradient-text" style={{ fontWeight: 800 }}>Kryzen</h1>
        <button
          onClick={onLeaderboard}
          className="btn-icon"
          aria-label="Leaderboard"
        >
          <Trophy className="w-5 h-5" />
        </button>
        <button
          onClick={() => setShowUserSearch(!showUserSearch)}
          className="btn-icon"
          aria-label="New Chat"
        >
          <UserPlus className="w-5 h-5" />
        </button>
        {onSearch && (
          <button
            onClick={onSearch}
            className="btn-icon"
            aria-label="Global search"
          >
            <Search className="w-5 h-5" />
          </button>
        )}
        <div className="relative">
          <button
            onClick={() => setShowMenu(v => !v)}
            className="btn-icon"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={showMenu}
          >
            <MoreVertical className="w-5 h-5" />
          </button>
          {showMenu && (
            <>
              <div className="fixed inset-0 z-10" onClick={closeMenu} />
              <div className="absolute right-0 top-full mt-2 w-52 rounded-xl kryzen-dropdown-glass py-1 z-20 text-sm max-h-[70vh] overflow-y-auto" role="menu">
                <button role="menuitem" onClick={menuFire(() => setShowNewGroup(true))} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                  <Users className="w-4 h-4 text-primary" />
                  New group
                </button>
                {onNotifications && (
                  <button role="menuitem" onClick={menuFire(onNotifications)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Bell className="w-4 h-4 text-primary" />
                    Notifications
                  </button>
                )}
                {onSaved && (
                  <button role="menuitem" onClick={menuFire(onSaved)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Bookmark className="w-4 h-4 text-primary" />
                    Saved messages
                  </button>
                )}
                {onHighlights && (
                  <button role="menuitem" onClick={menuFire(onHighlights)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Star className="w-4 h-4 text-primary" />
                    Highlights
                  </button>
                )}
                {onSettings && (
                  <button role="menuitem" onClick={menuFire(onSettings)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Settings className="w-4 h-4 text-primary" />
                    Settings
                  </button>
                )}
                <button role="menuitem" onClick={menuFire(() => setShowBroadcasts(true))} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                  <Megaphone className="w-4 h-4 text-primary" />
                  Broadcast lists
                </button>
                {lockEnabled && (
                  <button role="menuitem" onClick={menuFire(lockNow)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Lock className="w-4 h-4 text-primary" />
                    Lock now
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        <button
          onClick={onProfile}
          className="btn-icon"
          aria-label="Profile"
        >
          {user?.avatar_url ? (
            <img
              src={user.avatar_url}
              alt=""
              className="w-7 h-7 rounded-full object-cover"
            />
          ) : (
            <div className="w-7 h-7 rounded-full gradient-primary flex items-center justify-center text-white text-xs font-bold">
              {(user?.display_name || user?.username || '?')[0].toUpperCase()}
            </div>
          )}
        </button>
      </div>

      {/* Search: one prominent filter field. Global search (people,
          messages, chats) is an icon beside it on desktop — not a second
          full-width pseudo-input stacked below. Mobile already has the
          global-search icon in the header above. */}
      {!showContacts && !showSaved && !showCalls && !showBroadcasts && !showCommunities && !showChannels && (
        <div className="flex items-center">
          <div className="search-bar flex-1 min-w-0" style={{ background: 'rgba(20,20,42,0.6)', border: '1px solid rgba(255,255,255,0.06)', backdropFilter: 'blur(12px)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.02)' }}>
            <Search className="w-4 h-4 text-tertiary shrink-0" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder={activeTab === 'groups' ? 'Search groups...' : 'Search conversations...'}
              aria-label={activeTab === 'groups' ? 'Search groups' : 'Search conversations'}
              className="min-w-0"
            />
          </div>
          {onSearch && (
            <button
              onClick={onSearch}
              aria-label="Global search"
              title="Search people, messages, chats…"
              className="hidden lg:flex w-11 h-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground transition-colors shrink-0 mr-3"
            >
              <Search className="w-5 h-5" />
            </button>
          )}
        </div>
      )}

      {/* Chats / Groups scope (PE-1D) */}
      {!showContacts && !showSaved && !showCalls && !showBroadcasts && !showCommunities && !showChannels && (
        <div className="flex gap-1.5 px-3 pt-1" role="tablist" aria-label="Conversation scope">
          {(['chats', 'groups'] as const).map((t) => {
            const count = t === 'groups'
              ? conversations.filter((c: any) => c.is_group).length
              : conversations.length
            const selected = activeTab === t
            return (
              <button
                key={t}
                role="tab"
                aria-selected={selected}
                onClick={() => onTabChange(t)}
                className={`flex-1 py-2 rounded-xl text-[13px] font-bold transition-colors min-h-[44px] ${selected ? 'kryzen-accent-gradient text-white shadow' : 'bg-muted text-muted-foreground hover:bg-accent'}`}
              >
                {t === 'chats' ? 'Chats' : 'Groups'}
                <span className={`ml-1.5 text-[11px] font-semibold ${selected ? 'text-white/80' : 'text-tertiary'}`}>{count}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Content */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {showContacts ? (
          <ContactsPanel onClose={() => setShowContacts(false)} onChat={handleStartChat} onShare={(u: any) => setShareContact(u)} onSelectConversation={(cid: number) => { setCurrent(cid); fetchMessages(cid); setShowContacts(false); onMobileViewChange('chat') }} />
        ) : showSaved ? (
          <SavedMessagesPanel onClose={() => setShowSaved(false)} onJump={(cid: number) => { setCurrent(cid); fetchMessages(cid); setShowSaved(false); onMobileViewChange('chat') }} />
        ) : showCalls ? (
          <CallsPanel onClose={() => setShowCalls(false)} />
        ) : showBroadcasts ? (
          <BroadcastPanel onClose={() => setShowBroadcasts(false)} onOpenChat={(cid: number) => { setCurrent(cid); fetchMessages(cid); setShowBroadcasts(false); onMobileViewChange('chat') }} />
        ) : showCommunities ? (
          <CommunitiesPanel
            onClose={() => setShowCommunities(false)}
            conversations={conversations}
            onOpenChat={(cid: number) => { setCurrent(cid); fetchMessages(cid); setShowCommunities(false); onMobileViewChange('chat') }}
          />
        ) : showChannels ? (
          <ChannelsPanel onClose={() => setShowChannels(false)} />
        ) : showMemories ? (
          <MemoriesPanel onClose={() => setShowMemories(false)} onJump={(cid: number, mid: number) => { useChatStore.getState().jumpToMessageId(cid, mid); setShowMemories(false); onMobileViewChange('chat') }} />
        ) : showCatchUp ? (
          <CatchUpPanel onClose={() => setShowCatchUp(false)} onMobileChat={() => { setShowCatchUp(false); onMobileViewChange('chat') }} />
        ) : showPredictions ? (
          <PredictionsPanel onClose={() => setShowPredictions(false)} />
        ) : (
          <>
            {showUserSearch && (
              <div className="animate-slide-down">
                <UserSearch onSelect={handleStartChat} />
                <button
                  onClick={() => setShowUserSearch(false)}
                  className="w-full py-3 text-sm text-secondary hover:bg-elevated transition-colors"
                >
                  Close
                </button>
              </div>
            )}
            {showNewGroup && (
              <div className="p-4 space-y-3 animate-slide-down border-b border-subtle">
                <h3 className="font-semibold text-sm">New Group</h3>
                <input
                  value={groupTitle}
                  onChange={e => setGroupTitle(e.target.value)}
                  placeholder="Group name" aria-label="Group name"
                  className="w-full px-3 py-2.5 rounded-xl bg-elevated border border-medium outline-none text-sm"
                />
                <div className="flex flex-wrap gap-1.5">
                  {groupMembers.map((m: any) => (
                    <span key={m.id} className="pl-3 pr-1 py-0.5 rounded-full gradient-primary text-white text-xs flex items-center gap-1">
                      {m.display_name}
                      <button onClick={() => setGroupMembers(gm => gm.filter((x: any) => x.id !== m.id))} aria-label={`Remove ${m.display_name || m.username || 'member'}`} title="Remove member" className="w-9 h-9 -my-1 flex items-center justify-center rounded-full text-white/90 hover:bg-white/15"><span aria-hidden="true">×</span></button>
                    </span>
                  ))}
                </div>
                <UserSearch onSelect={(u: any) => {
                  if (!groupMembers.find((m: any) => m.id === u.id)) setGroupMembers([...groupMembers, u])
                }} />
                <div className="flex gap-2">
                  <button onClick={handleCreateGroup} className="flex-1 py-2.5 rounded-xl btn-primary text-sm font-medium">
                    Create
                  </button>
                  <button onClick={() => setShowNewGroup(false)} className="px-4 py-2.5 rounded-xl btn-secondary text-sm">
                    Cancel
                  </button>
                </div>
              </div>
            )}
            <div className="flex-1 min-h-0">
              <ConversationList
                conversations={filteredByTab}
                activeId={currentConversationId}
                onChanged={() => fetchConversations()}
                onSelect={(id: number) => handleSelect(id)}
                search={search}
                onSearch={setSearch}
                typingMap={typingMap}
                currentUserId={user?.id}
                onPin={handlePin}
                onArchive={handleArchive}
                onMute={onMute}
                loading={loadingConvs}
                emptyHint={activeTab === 'groups' ? {
                  title: search ? 'No groups match' : 'No groups yet',
                  text: search
                    ? 'Try a different search.'
                    : 'Groups you join or create will live here. Start one to bring people together.',
                  actionLabel: search ? undefined : 'New group',
                  onAction: search ? undefined : () => setShowNewGroup(true),
                } : undefined}
              />
            </div>
          </>
        )}
        {shareContact && (
          <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 modal-entrance">
            <div className="bg-card rounded-2xl w-full max-w-md max-h-[80vh] flex flex-col border border-border kryzen-glass-strong modal-entrance">
              <div className="p-4 border-b border-border">
                <h3 className="font-semibold">Share contact</h3>
                <p className="text-sm text-muted-foreground truncate">
                  {shareContact.display_name} (@{shareContact.username})
                </p>
              </div>
              <div className="flex-1 overflow-y-auto p-2 space-y-1">
                {conversations.map((c: any) => (
                  <label key={c.id} className="flex items-center gap-3 p-2 hover:bg-muted rounded-xl cursor-pointer transition-colors">
                    <input type="checkbox" id={`sharec-${c.id}`} className="w-4 h-4" />
                    <div className="w-8 h-8 rounded-full kryzen-accent-gradient text-white flex items-center justify-center text-xs font-bold shrink-0">
                      {(c.title || '?')[0]}
                    </div>
                    <span className="text-sm font-medium flex-1 truncate">{c.title}</span>
                  </label>
                ))}
              </div>
              <div className="p-3 border-t border-border flex gap-2">
                <button onClick={() => setShareContact(null)} className="flex-1 py-2 rounded-xl bg-muted transition-colors hover:bg-muted/80">Cancel</button>
                <button onClick={async () => {
                  const ids: number[] = []
                  conversations.forEach((c: any) => {
                    const el = document.getElementById(`sharec-${c.id}`) as HTMLInputElement
                    if (el?.checked) ids.push(c.id)
                  })
                  if (ids.length === 0 || !shareContact) return
                  const body = JSON.stringify({ contact: { user_id: shareContact.id, username: shareContact.username, display_name: shareContact.display_name, avatar_url: shareContact.avatar_url || null } })
                  const st = useChatStore.getState()
                  for (const cid of ids) {
                    try { await st.sendMessage(cid, body, undefined, undefined, 'contact') } catch {}
                  }
                  setShareContact(null)
                }} className="flex-1 py-2 rounded-xl bg-primary text-primary-foreground font-medium transition-colors hover:bg-primary/90">Share</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
