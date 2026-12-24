import { useEffect, useMemo, useRef, useState } from 'react'
import { AnchoredMenu } from './AnchoredMenu'
import { useAuthStore } from '../store/auth'
import { useChatStore } from '../store/chat'
import { ConversationList } from './ConversationList'
import { UserSearch } from './UserSearch'
import { ContactsPanel } from './ContactsPanel'
import { SavedMessagesPanel } from './SavedMessagesPanel'
import { BroadcastPanel } from './BroadcastPanel'
import { MemoriesPanel } from './MemoriesPanel'
import { CatchUpPanel } from './CatchUpPanel'
import { PredictionsPanel } from './PredictionsPanel'
import { convApi } from '../services/api'
import { Search, Settings, Trophy, MoreVertical, Bell, Bookmark, Star, Lock, Megaphone, RotateCw } from 'lucide-react'
import { AssistiveBall } from './AssistiveBall'
import { useEscapeKey } from '../hooks/useDismiss'
import { useLockStore } from '../store/lock'
import { useToastStore } from '../store/toast'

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
  onKronAgent,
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
  /** Phase 32: assistive ball's Kron Agent action (existing AgentPanel). */
  onKronAgent?: () => void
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
  const [showBroadcasts, setShowBroadcasts] = useState(false)
  const [showMemories, setShowMemories] = useState(false)
  const [showCatchUp, setShowCatchUp] = useState(false)
  const [showPredictions, setShowPredictions] = useState(false)
  // Phase 34: Saved/Broadcast live in the sidebar (not ChatPanels), so
  // ChatPage's closeTopMost never saw them and Escape did nothing.
  // Inner layers (confirm dialogs, create/edit forms, search) register
  // on the same escape stack after this, so they close first.
  useEscapeKey(() => { setShowSaved(false); setShowBroadcasts(false) }, showSaved || showBroadcasts)
  const [shareContact, setShareContact] = useState<any | null>(null)
  const [showNewGroup, setShowNewGroup] = useState(false)
  const [groupTitle, setGroupTitle] = useState('')
  const [groupMembers, setGroupMembers] = useState<any[]>([])
  const [showMenu, setShowMenu] = useState(false)
  const [menuFromKeyboard, setMenuFromKeyboard] = useState(false)
  const [refreshingChats, setRefreshingChats] = useState(false)
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)
  const toast = useToastStore((s) => s.push)
  const lockEnabled = useLockStore((s) => s.enabled)
  const lockNow = useLockStore((s) => s.lock)
  const closeMenu = () => setShowMenu(false)
  // Visible at every breakpoint (Phase 15.1): the gesture guide promises
  // a Refresh chats button alternative to pull-to-refresh, but it only
  // existed in the mobile header menu, which desktop never renders.
  const handleRefreshChats = async () => {
    if (refreshingChats) return
    setRefreshingChats(true)
    try { await fetchConversations() } catch { toast('Could not refresh chats — try again.', 'error') } finally { setRefreshingChats(false) }
  }
  const menuFire = (fn?: () => void) => () => { closeMenu(); fn?.() }

  const closeSidebarSubPanels = () => {
    setShowContacts(false)
    setShowSaved(false)
    setShowBroadcasts(false)
    setShowMemories(false)
    setShowCatchUp(false)
    setShowPredictions(false)
  }
  const openNewChat = () => {
    closeSidebarSubPanels()
    setShowNewGroup(false)
    setShowUserSearch(true)
  }
  const openNewGroup = () => {
    closeSidebarSubPanels()
    setShowUserSearch(false)
    setShowNewGroup(true)
  }

  // Opened from anywhere (assistive ball, command palette) via 'kb:new-group'.
  useEffect(() => {
    const open = () => openNewGroup()
    window.addEventListener('kb:new-group', open)
    return () => window.removeEventListener('kb:new-group', open)
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      } else {
        toast('Could not start the chat — try again.', 'error')
      }
    } catch {
      toast('Could not start the chat — try again.', 'error')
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
      } else {
        toast('Could not create the group — try again.', 'error')
      }
    } catch {
      toast('Could not create the group — try again.', 'error')
    }
  }

  // Errors propagate on purpose: ConversationList's menu/swipe handlers
  // show the failure (and only toast success after this resolves).
  const handlePin = async (id: number) => {
    await convApi.pin(id)
    await fetchConversations()
  }

  const handleArchive = async (id: number) => {
    await convApi.archive(id)
    await fetchConversations()
  }

  return (
    <aside className="conv-panel col-12 col-lg-4 col-xl-3 phase32-ball-host" aria-label="Conversations">
      {/* Mobile Header */}
      <header className="mobile-header">
        <h1 className="mobile-header-title" style={{ fontWeight: 800 }}>Kronizen</h1>
        <button
          type="button"
          onClick={onLeaderboard}
          className="btn-icon"
          aria-label="Leaderboard"
          title="Leaderboard"
        >
          <Trophy className="w-5 h-5" />
        </button>
        {onSearch && (
          <button
            type="button"
            onClick={onSearch}
            className="btn-icon"
            aria-label="Global search"
            title="Global search"
          >
            <Search className="w-5 h-5" />
          </button>
        )}
        <div className="relative">
          <button
            ref={menuBtnRef}
            onClick={(e) => { setMenuFromKeyboard(e.detail === 0); setShowMenu(v => !v) }}
            className="btn-icon"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={showMenu}
          >
            <MoreVertical className="w-5 h-5" />
          </button>
          <AnchoredMenu
            open={showMenu}
            anchorRef={menuBtnRef}
            onClose={closeMenu}
            ariaLabel="Sidebar options"
            menuWidth={208}
            preferredHeight={420}
            autoFocusFirst={menuFromKeyboard}
          >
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
                {onLeaderboard && (
                  <button role="menuitem" onClick={menuFire(onLeaderboard)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Trophy className="w-4 h-4 text-primary" />
                    Leaderboard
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
                <button role="menuitem" onClick={menuFire(() => { void handleRefreshChats() })} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                  <RotateCw className="w-4 h-4 text-primary" />
                  Refresh chats
                </button>
                {lockEnabled && (
                  <button role="menuitem" onClick={menuFire(lockNow)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Lock className="w-4 h-4 text-primary" />
                    Lock now
                  </button>
                )}
          </AnchoredMenu>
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
              loading="lazy"
              decoding="async"
              className="w-7 h-7 rounded-full object-cover"
            />
          ) : (
            <div className="w-7 h-7 rounded-full gradient-primary flex items-center justify-center text-white text-xs font-bold">
              {(user?.display_name || user?.username || '?')[0].toUpperCase()}
            </div>
          )}
        </button>
      </header>

      {/* Search: one prominent filter field. Global search (people,
          messages, chats) is an icon beside it on desktop — not a second
          full-width pseudo-input stacked below. Mobile already has the
          global-search icon in the header above. */}
      {!showContacts && !showSaved && !showBroadcasts && (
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
          <button
            type="button"
            onClick={() => { void handleRefreshChats() }}
            disabled={refreshingChats || loadingConvs}
            aria-busy={refreshingChats || loadingConvs}
            aria-label="Refresh chats"
            title="Refresh chats"
            className="sidebar-refresh-btn"
          >
            <RotateCw className={`w-4 h-4 ${refreshingChats || loadingConvs ? 'sidebar-refresh-spin' : ''}`} aria-hidden="true" />
            <span>{refreshingChats ? 'Refreshing…' : 'Refresh chats'}</span>
          </button>
          {onSearch && (
            <button
              type="button"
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
      {!showContacts && !showSaved && !showBroadcasts && (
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
                className={`flex-1 py-2 rounded-xl text-[13px] font-bold transition-colors min-h-[44px] ${selected ? 'bg-primary/15 text-primary shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.35)]' : 'bg-muted text-muted-foreground hover:bg-accent'}`}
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
          <SavedMessagesPanel onClose={() => setShowSaved(false)} onJump={(cid: number, mid?: number) => { if (mid) useChatStore.getState().jumpToMessageId(cid, mid); else { setCurrent(cid); fetchMessages(cid) } setShowSaved(false); onMobileViewChange('chat') }} />
        ) : showBroadcasts ? (
          <BroadcastPanel onClose={() => setShowBroadcasts(false)} onOpenChat={(cid: number) => { setCurrent(cid); fetchMessages(cid); setShowBroadcasts(false); onMobileViewChange('chat') }} />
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
                  className="w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-elevated border border-medium outline-none text-base"
                />
                <div className="flex flex-wrap gap-1.5">
                  {groupMembers.map((m: any) => (
                    <span key={m.id} className="pl-3 pr-1 py-0.5 rounded-full gradient-primary text-white text-xs flex items-center gap-1">
                      {m.display_name}
                      <button onClick={() => setGroupMembers(gm => gm.filter((x: any) => x.id !== m.id))} aria-label={`Remove ${m.display_name || m.username || 'member'}`} title="Remove member" className="w-11 h-11 -my-2 flex items-center justify-center rounded-full text-white/90 hover:bg-white/15"><span aria-hidden="true">×</span></button>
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
                onRefresh={() => fetchConversations()}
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
                  onAction: search ? undefined : openNewGroup,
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
                <button onClick={() => setShareContact(null)} className="flex-1 min-h-[44px] py-2 rounded-xl bg-muted transition-colors hover:bg-muted/80">Cancel</button>
                <button onClick={async () => {
                  const ids: number[] = []
                  conversations.forEach((c: any) => {
                    const el = document.getElementById(`sharec-${c.id}`) as HTMLInputElement
                    if (el?.checked) ids.push(c.id)
                  })
                  if (ids.length === 0 || !shareContact) return
                  const body = JSON.stringify({ contact: { user_id: shareContact.id, username: shareContact.username, display_name: shareContact.display_name, avatar_url: shareContact.avatar_url || null } })
                  const st = useChatStore.getState()
                  let failures = 0
                  for (const cid of ids) {
                    try { await st.sendMessage(cid, body, undefined, undefined, 'contact') } catch { failures++ }
                  }
                  if (failures > 0) toast(`Contact could not be shared to ${failures} chat${failures === 1 ? '' : 's'} — try again.`, 'error')
                  setShareContact(null)
                }} className="flex-1 min-h-[44px] py-2 rounded-xl bg-primary text-primary-foreground font-medium transition-colors hover:bg-primary/90">Share</button>
              </div>
            </div>
          </div>
        )}
      </div>
      {!showContacts && !showSaved && !showBroadcasts && !showMemories && !showCatchUp && !showPredictions && (
        <AssistiveBall
          onNewChat={openNewChat}
          onNewGroup={openNewGroup}
          onKronAgent={onKronAgent}
        />
      )}
    </aside>
  )
}
