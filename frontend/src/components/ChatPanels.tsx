import { lazy, Suspense, type ReactNode } from 'react'
import { prettyPreview } from '../utils/messageEffects'
import { useChatStore } from '../store/chat'
import { useAuthStore } from '../store/auth'
import { useProfileViewStore } from '../store/profileView'
import { X } from 'lucide-react'

// Phase 19 (track A): every panel is its own chunk, loaded on first open
// instead of riding in the ChatPage bundle. Panels only render while open
// (see below), so lazy() never downloads a section the user didn't ask
// for; the nav prefetches Status/Calls/Communities/Channels on
// hover/focus/touch and on idle (utils/prefetchPanels), so first tap is
// normally already warm. Named exports map to lazy's default contract.
const ProfilePanel = lazy(() => import('./ProfilePanel').then(m => ({ default: m.ProfilePanel })))
const GroupPanel = lazy(() => import('./GroupPanel').then(m => ({ default: m.GroupPanel })))
const SettingsPanel = lazy(() => import('./SettingsPanel').then(m => ({ default: m.SettingsPanel })))
const NotificationPanel = lazy(() => import('./NotificationPanel').then(m => ({ default: m.NotificationPanel })))
const SavedMessagesPanel = lazy(() => import('./SavedMessagesPanel').then(m => ({ default: m.SavedMessagesPanel })))
const RemindersPanel = lazy(() => import('./RemindersPanel').then(m => ({ default: m.RemindersPanel })))
const HighlightsPanel = lazy(() => import('./HighlightsPanel').then(m => ({ default: m.HighlightsPanel })))
const ContactsPanel = lazy(() => import('./ContactsPanel').then(m => ({ default: m.ContactsPanel })))
const CommunitiesPanel = lazy(() => import('./CommunitiesPanel').then(m => ({ default: m.CommunitiesPanel })))
const ChannelsPanel = lazy(() => import('./ChannelsPanel').then(m => ({ default: m.ChannelsPanel })))
const CallsPanel = lazy(() => import('./CallsPanel').then(m => ({ default: m.CallsPanel })))
const StatusPanel = lazy(() => import('./StatusPanel').then(m => ({ default: m.StatusPanel })))
const PollPanel = lazy(() => import('./PollPanel').then(m => ({ default: m.PollPanel })))
const EventPanel = lazy(() => import('./EventPanel'))
const ScheduleMessage = lazy(() => import('./ScheduleMessage'))
const ChatInsights = lazy(() => import('./ChatInsights'))
const AgentPanel = lazy(() => import('./AgentPanel').then(m => ({ default: m.AgentPanel })))
const Leaderboard = lazy(() => import('./Leaderboard').then(m => ({ default: m.Leaderboard })))
const ThemePicker = lazy(() => import('./ThemePicker').then(m => ({ default: m.ThemePicker })))
const UserProfilePanel = lazy(() => import('./UserProfilePanel').then(m => ({ default: m.UserProfilePanel })))

/**
 * Accessible loading shell shown while a panel chunk downloads. It keeps
 * a working Close control (Escape also still closes via ChatPage's
 * closeTopMost, which keys off the same open flags), so a slow chunk can
 * never trap the user in an empty sheet. `bare` is for panels whose
 * header/close already render in ChatPanels (Events/Scheduled/Insights),
or in the panel itself (Polls — Phase 29.1, so its heading never duplicates):
 * only the skeleton body is needed there.
 */
function PanelFallback({ label, onClose, bare }: { label: string; onClose?: () => void; bare?: boolean }) {
  const skeleton = (
    <div className="flex-1 overflow-y-auto p-3 space-y-2" aria-hidden="true">
      <div className="kz29-skeleton h-16" />
      <div className="kz29-skeleton h-16" />
      <div className="kz29-skeleton h-16" />
      <div className="kz29-skeleton h-16" />
    </div>
  )
  if (bare) {
    return (
      <div role="status" aria-live="polite" aria-busy="true" aria-label={`Loading ${label}`} className="kz29-panel flex flex-col h-full">
        {skeleton}
      </div>
    )
  }
  return (
    <div role="status" aria-live="polite" aria-busy="true" aria-label={`Loading ${label}`} className="kz29-panel flex flex-col h-full">
      <div className="kz29-header flex items-center justify-between p-3 shrink-0">
        <h3 className="kz29-title">{label}</h3>
        {onClose && (
          <button aria-label={`Close ${label}`} title={`Close ${label}`} onClick={onClose} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
        )}
      </div>
      {skeleton}
    </div>
  )
}

function PanelSuspense({ label, onClose, bare, children }: { label: string; onClose?: () => void; bare?: boolean; children: ReactNode }) {
  return <Suspense fallback={<PanelFallback label={label} onClose={onClose} bare={bare} />}>{children}</Suspense>
}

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
  setShowInsights,
  onCall,
  onSearchInChat,
  onWallpaper,
  onEditOwnProfile
}: any) {
  const { currentConversationId } = useChatStore() as any
  const conversations = useChatStore((s: any) => s.conversations)
  const currentConv = useChatStore(s => s.conversations.find((c: any) => c.id === currentConversationId))
  const currentUserId = useAuthStore(s => s.user?.id) ?? 0
  // Phase 28: profile sheet overlays any open panel (or stands alone).
  const profileUsername = useProfileViewStore((s) => s.username)
  const closeProfile = useProfileViewStore((s) => s.closeProfile)

  const anyPanelOpen = showProfile || showGroupInfo || showSettings || showNotifications ||
    showSaved || showReminders || showHighlights || showContacts || showCommunities || showChannels || showCalls || showStatus || showPolls || showPinned ||
    showEvents || showSchedule || showInsights || showAgentPanel || showLeaderboard || showTheme || !!profileUsername

  if (!anyPanelOpen) return null

  // Panels opened inside a conversation (Polls, Events, …): on mobile the
  // bottom nav is hidden there and the composer shows instead, so the
  // sheet must run full-height or the composer strip peeks out below it.
  const inConversationPanel = showPolls || showEvents || showSchedule || showInsights || showPinned || showGroupInfo || !!profileUsername

  return (
    <div className={`chat-panels-sheet kz29-panel${inConversationPanel ? ' chat-panels-sheet--full' : ''} fixed inset-0 z-50 flex flex-col animate-slide-up`} style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}>
      {showProfile && <PanelSuspense label="Profile" onClose={onClose}><ProfilePanel onClose={onClose} /></PanelSuspense>}
      {showGroupInfo && currentConv && <PanelSuspense label="Group info" onClose={onClose}><GroupPanel conversation={currentConv} onClose={onClose} onUpdated={onUpdated || (() => {})} onCall={onCall} onSearch={onSearchInChat} onWallpaper={onWallpaper} /></PanelSuspense>}
      {showSettings && <PanelSuspense label="Settings" onClose={onClose}><SettingsPanel onClose={onClose} /></PanelSuspense>}
      {showNotifications && <PanelSuspense label="Notifications" onClose={onClose}><NotificationPanel onClose={onClose} onSelect={(cid: number) => { onClose(); onJump(cid) }} /></PanelSuspense>}
      {showSaved && <PanelSuspense label="Saved messages" onClose={onClose}><SavedMessagesPanel onClose={onClose} onJump={onJump} conversations={conversations} onUnsave={onUnsaveSaved} /></PanelSuspense>}
      {showReminders && <PanelSuspense label="Reminders" onClose={onClose}><RemindersPanel onClose={onClose} onOpenConversation={(cid: number) => { onClose(); onJump(cid) }} /></PanelSuspense>}
      {showHighlights && <PanelSuspense label="Highlights" onClose={onClose}><HighlightsPanel onClose={onClose} onViewer={(statuses: any[], idx: number) => { onClose(); onStatusViewer(statuses, idx) }} /></PanelSuspense>}
      {showContacts && <PanelSuspense label="Contacts" onClose={onClose}><ContactsPanel onClose={onClose} onChat={onChat} onSelectConversation={(cid: number) => { onClose(); onJump(cid) }} /></PanelSuspense>}
      {showCommunities && <PanelSuspense label="Communities" onClose={onClose}><CommunitiesPanel onClose={onClose} conversations={conversations} onOpenChat={(cid: number) => { onClose(); onJump(cid) }} /></PanelSuspense>}
      {showChannels && <PanelSuspense label="Channels" onClose={onClose}><ChannelsPanel onClose={onClose} /></PanelSuspense>}
      {showCalls && <PanelSuspense label="Calls" onClose={onClose}><CallsPanel onClose={onClose} onCallBack={onCallBack} onMessage={(cid: number) => { onClose(); onJump(cid) }} /></PanelSuspense>}
      {showStatus && <PanelSuspense label="Status" onClose={onClose}><StatusPanel onClose={onClose} onViewer={onStatusViewer || (() => {})} /></PanelSuspense>}
      {showPolls && currentConv && <PanelSuspense label="Polls" bare><PollPanel conversationId={currentConv.id} onClose={() => setShowPolls(false)} /></PanelSuspense>}
      {/* Phase 30: pinned panel kept but unreachable from the chat menu —
          the WhatsApp-style PinnedBar under the header replaced it. */}
      {showPinned && (
        <div className="kz29-panel flex flex-col h-full">
          <div className="kz29-header flex items-center justify-between p-3 shrink-0">
            <h3 className="kz29-title">Pinned Messages</h3>
            <button aria-label="Close pinned messages" title="Close pinned messages" onClick={() => setShowPinned(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {pinnedMessages.length === 0 ? (
              <div className="kz29-empty"><p className="text-sm font-semibold">No pinned messages</p><p className="text-xs text-muted-foreground mt-1">Pin a message and it will live here.</p></div>
            ) : pinnedMessages.map((msg: any) => (
              <button key={msg.id} type="button" aria-label={`Jump to pinned message from ${msg.sender_display_name || 'someone'}`} className="kz29-card w-full text-left text-sm min-h-[44px]" onClick={() => { setShowPinned(false); if (currentConversationId) void (useChatStore.getState() as any).jumpToMessageId?.(currentConversationId, msg.id) }}>
                <p className="text-xs text-muted-foreground">{msg.sender_display_name} • {new Date(msg.pinned_at || msg.created_at).toLocaleString()}</p>
                <p className="mt-1 line-clamp-3">{prettyPreview(msg.content)}</p>
              </button>
            ))}
          </div>
        </div>
      )}
      {showEvents && currentConv && (
        <div className="kz29-panel flex flex-col h-full">
          <div className="kz29-header flex items-center justify-between p-3 shrink-0">
            <h3 className="kz29-title">Events</h3>
            <button aria-label="Close events" title="Close events" onClick={() => setShowEvents(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <PanelSuspense label="Events" bare><EventPanel convId={currentConv.id} userId={currentUserId} /></PanelSuspense>
          </div>
        </div>
      )}
      {showSchedule && currentConv && (
        <div className="kz29-panel flex flex-col h-full">
          <div className="kz29-header flex items-center justify-between p-3 shrink-0">
            <h3 className="kz29-title">Scheduled</h3>
            <button aria-label="Close scheduled messages" title="Close scheduled messages" onClick={() => setShowSchedule(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          {/* Phase 30: ScheduleMessage owns its scroll (full sheet). */}
          <div className="flex-1 min-h-0 flex flex-col">
            <PanelSuspense label="Scheduled messages" bare><ScheduleMessage convId={currentConv.id} /></PanelSuspense>
          </div>
        </div>
      )}
      {showInsights && currentConv && (
        <div className="kz29-panel flex flex-col h-full">
          <div className="kz29-header flex items-center justify-between p-3 shrink-0">
            <h3 className="kz29-title">Insights</h3>
            <button aria-label="Close insights" title="Close insights" onClick={() => setShowInsights(false)} className="p-2 rounded-lg hover:bg-muted transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <PanelSuspense label="Insights" bare><ChatInsights convId={currentConv.id} /></PanelSuspense>
          </div>
        </div>
      )}
      {showAgentPanel && (
        <div className="flex flex-col h-full bg-background">
          <PanelSuspense label="Kronizen AI" onClose={onClose}><AgentPanel onClose={onClose} onMinimize={onClose} /></PanelSuspense>
        </div>
      )}
      {showLeaderboard && <PanelSuspense label="Leaderboard" onClose={onClose}><Leaderboard onClose={onClose} /></PanelSuspense>}
      {showTheme && <PanelSuspense label="Theme" onClose={onClose}><ThemePicker onClose={onClose} /></PanelSuspense>}
      {profileUsername && (
        <div className="absolute inset-0 z-10 bg-background flex flex-col animate-slide-up" style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}>
          <PanelSuspense label="Profile" onClose={closeProfile}>
            <UserProfilePanel
              username={profileUsername}
              onClose={closeProfile}
              onJump={(cid: number) => { closeProfile(); onClose(); onJump(cid) }}
              onChat={onChat}
              onCallBack={(target: any) => { closeProfile(); onCallBack?.(target) }}
              onEditOwn={() => { closeProfile(); onEditOwnProfile?.() }}
            />
          </PanelSuspense>
        </div>
      )}
    </div>
  )
}
