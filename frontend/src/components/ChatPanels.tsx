import { ProfilePanel } from './ProfilePanel'
import { GroupPanel } from './GroupPanel'
import { SettingsPanel } from './SettingsPanel'
import { NotificationPanel } from './NotificationPanel'
import { SavedMessagesPanel } from './SavedMessagesPanel'
import { RemindersPanel } from './RemindersPanel'
import { HighlightsPanel } from './HighlightsPanel'
import { ContactsPanel } from './ContactsPanel'
import { CommunitiesPanel } from './CommunitiesPanel'
import { ChannelsPanel } from './ChannelsPanel'
import { CallsPanel } from './CallsPanel'
import { StatusPanel } from './StatusPanel'
import { PollPanel } from './PollPanel'
import EventPanel from './EventPanel'
import ScheduleMessage from './ScheduleMessage'
import ChatInsights from './ChatInsights'
import { prettyPreview } from '../utils/messageEffects'
import { AgentPanel } from './AgentPanel'
import { Leaderboard } from './Leaderboard'
import { ThemePicker } from './ThemePicker'
import { useChatStore } from '../store/chat'
import { useAuthStore } from '../store/auth'
import { X } from 'lucide-react'

export function ChatPanels({
  showProfile,
  showGroupInfo,
  showSettings,
  showNotifications,
  showSaved,
  showReminders,
  showHighlights,
  showContacts,
  showCommunities,
  showChannels,
  showCalls,
  showStatus,
  showPolls,
  showPinned,
  showEvents,
  showSchedule,
  showInsights,
  showAgentPanel,
  showLeaderboard,
  showTheme,
  onClose,
  onJump,
  onUnsaveSaved,
  onChat,
  onCallBack,
  onStatusViewer,
  onUpdated,
  pinnedMessages,
  setPinnedMessages,
  setShowPinned,
  setShowPolls,
  setShowEvents,
  setShowSchedule,
  setShowInsights
}: any) {
  const { currentConversationId } = useChatStore() as any
  const conversations = useChatStore((s: any) => s.conversations)
  const currentConv = useChatStore(s => s.conversations.find((c: any) => c.id === currentConversationId))
  const currentUserId = useAuthStore(s => s.user?.id) ?? 0

  const anyPanelOpen = showProfile || showGroupInfo || showSettings || showNotifications ||
    showSaved || showReminders || showHighlights || showContacts || showCommunities || showChannels || showCalls || showStatus || showPolls || showPinned ||
    showEvents || showSchedule || showInsights || showAgentPanel || showLeaderboard || showTheme

  if (!anyPanelOpen) return null

  return (
    <div className="chat-panels-sheet fixed inset-0 z-50 flex flex-col bg-background animate-slide-up" style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}>
      {showProfile && <ProfilePanel onClose={onClose} />}
      {showGroupInfo && currentConv && <GroupPanel conversation={currentConv} onClose={onClose} onUpdated={onUpdated || (() => {})} />}
      {showSettings && <SettingsPanel onClose={onClose} />}
      {showNotifications && <NotificationPanel onClose={onClose} onSelect={(cid: number) => { onClose(); onJump(cid) }} />}
      {showSaved && <SavedMessagesPanel onClose={onClose} onJump={onJump} conversations={conversations} onUnsave={onUnsaveSaved} />}
      {showReminders && <RemindersPanel onClose={onClose} onOpenConversation={(cid: number) => { onClose(); onJump(cid) }} />}
      {showHighlights && <HighlightsPanel onClose={onClose} onViewer={(statuses: any[], idx: number) => { onClose(); onStatusViewer(statuses, idx) }} />}
      {showContacts && <ContactsPanel onClose={onClose} onChat={onChat} onSelectConversation={(cid: number) => { onClose(); onJump(cid) }} />}
      {showCommunities && <CommunitiesPanel onClose={onClose} conversations={conversations} onOpenChat={(cid: number) => { onClose(); onJump(cid) }} />}
      {showChannels && <ChannelsPanel onClose={onClose} />}
      {showCalls && <CallsPanel onClose={onClose} onCallBack={onCallBack} onMessage={(cid: number) => { onClose(); onJump(cid) }} />}
      {showStatus && <StatusPanel onClose={onClose} onViewer={onStatusViewer || (() => {})} />}
      {showPolls && currentConv && <PollPanel conversationId={currentConv.id} onClose={() => setShowPolls(false)} />}
      {showPinned && (
        <div className="flex flex-col h-full bg-background">
          <div className="flex items-center justify-between p-3 border-b border-border shrink-0">
            <h3 className="font-semibold text-sm">Pinned Messages</h3>
            <button aria-label="Close pinned messages" title="Close pinned messages" onClick={() => setShowPinned(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {pinnedMessages.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">No pinned messages</p>
            ) : pinnedMessages.map((msg: any) => (
              <button key={msg.id} type="button" aria-label={`Jump to pinned message from ${msg.sender_display_name || 'someone'}`} className="w-full text-left p-3 rounded-xl bg-muted border border-border text-sm hover:bg-muted/80 transition-colors" onClick={() => { setShowPinned(false); if (currentConversationId) void (useChatStore.getState() as any).jumpToMessageId?.(currentConversationId, msg.id) }}>
                <p className="text-xs text-muted-foreground">{msg.sender_display_name} • {new Date(msg.pinned_at || msg.created_at).toLocaleString()}</p>
                <p className="mt-1 line-clamp-3">{prettyPreview(msg.content)}</p>
              </button>
            ))}
          </div>
        </div>
      )}
      {showEvents && currentConv && (
        <div className="flex flex-col h-full bg-background">
          <div className="flex items-center justify-between p-3 border-b border-border shrink-0">
            <h3 className="font-semibold text-sm">Events</h3>
            <button aria-label="Close events" title="Close events" onClick={() => setShowEvents(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <EventPanel convId={currentConv.id} userId={currentUserId} />
          </div>
        </div>
      )}
      {showSchedule && currentConv && (
        <div className="flex flex-col h-full bg-background">
          <div className="flex items-center justify-between p-3 border-b border-border shrink-0">
            <h3 className="font-semibold text-sm">Scheduled</h3>
            <button aria-label="Close scheduled messages" title="Close scheduled messages" onClick={() => setShowSchedule(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <ScheduleMessage convId={currentConv.id} />
          </div>
        </div>
      )}
      {showInsights && currentConv && (
        <div className="flex flex-col h-full bg-background">
          <div className="flex items-center justify-between p-3 border-b border-border shrink-0">
            <h3 className="font-semibold text-sm">Insights</h3>
            <button aria-label="Close insights" title="Close insights" onClick={() => setShowInsights(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <ChatInsights convId={currentConv.id} />
          </div>
        </div>
      )}
      {showAgentPanel && (
        <div className="flex flex-col h-full bg-background">
          <AgentPanel onClose={onClose} onMinimize={onClose} />
        </div>
      )}
      {showLeaderboard && <Leaderboard onClose={onClose} />}
      {showTheme && <ThemePicker onClose={onClose} />}
    </div>
  )
}
