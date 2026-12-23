import { Conversation } from '../types'
import { formatLastSeen, initials } from '../utils/format'
import { Users, ArrowLeft, Phone, Video, Search, Sparkles, MoreVertical, Bot, Palette, Settings, BarChart3, CalendarDays, Pin, Clock3, Lightbulb, Info, Image, Lock, Unlock, Dices, Languages } from 'lucide-react'
import { useLockStore } from '../store/lock'
import { useDisplayTitle } from '../utils/nicknames'
import { useRef, useState } from 'react'
import { AnchoredMenu } from './AnchoredMenu'
import { useProfileViewStore } from '../store/profileView'

export type ExtrasKey = 'polls' | 'events' | 'pinned' | 'schedule' | 'insights' | 'export' | 'wallpaper' | 'lock' | 'timer' | 'archive' | 'draw' | 'autoreply' | 'autotranslate'

export function ChatHeader({
  conv,
  currentUserId,
  onBack,
  onInfo,
  onCall,
  onMute,
  muted,
  onSearch,
  handleRefresh,
  onAi,
  onAgent,
  onTheme,
  onSettings,
  onExtras,
  autoTranslateOn,
}: {
  conv: Conversation | null
  currentUserId?: number
  onBack?: () => void
  onInfo?: () => void
  onCall?: (type: 'voice' | 'video') => void
  onMute?: () => void
  muted?: boolean
  onSearch?: () => void
  handleRefresh?: () => void
  onAi?: () => void
  onAgent?: () => void
  onTheme?: () => void
  onSettings?: () => void
  onExtras?: (key: ExtrasKey) => void
  autoTranslateOn?: boolean
}) {
  const [showMenu, setShowMenu] = useState(false)
  const [menuFromKeyboard, setMenuFromKeyboard] = useState(false)
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)
  const close = () => setShowMenu(false)
  const fire = (fn?: () => void) => () => { close(); fn?.() }

  const menuItems: { label: string; icon: any; run?: () => void; danger?: boolean }[] = [
    ...(onAi ? [{ label: 'AI Assistant', icon: Sparkles, run: onAi }] : []),
    ...(onTheme ? [{ label: 'Theme', icon: Palette, run: onTheme }] : []),
    ...(onSettings ? [{ label: 'Settings', icon: Settings, run: onSettings }] : []),
  ]
  const chatLocked = useLockStore((s) => (conv ? s.lockedIds.includes(conv.id) : false))
  const extrasItems: { key: ExtrasKey; label: string; icon: any }[] = onExtras ? [
    { key: 'polls', label: 'Polls', icon: BarChart3 },
    { key: 'events', label: 'Events', icon: CalendarDays },
    { key: 'pinned', label: 'Pinned messages', icon: Pin },
    { key: 'schedule', label: 'Scheduled', icon: Clock3 },
    { key: 'insights', label: 'Insights', icon: Lightbulb },
    { key: 'draw', label: 'Lucky draw', icon: Dices },
    { key: 'autotranslate', label: autoTranslateOn ? 'Auto-translate on' : 'Auto-translate', icon: Languages },
    { key: 'wallpaper', label: 'Chat wallpaper', icon: Image },
    { key: 'lock', label: chatLocked ? 'Unlock chat' : 'Lock chat', icon: chatLocked ? Unlock : Lock },
  ] : []
  const title = useDisplayTitle(conv?.id, conv?.title)
  const openProfile = useProfileViewStore((s) => s.openProfile)
  // Phase 28: tapping avatar+name opens the person's profile (1:1) or
  // group info (group). Contact info stays in the overflow menu.
  const otherMember = conv && !conv.is_group
    ? (conv.members || []).find(m => m.user_id !== currentUserId)
    : undefined
  const headerTap = () => {
    if (conv?.is_group) onInfo?.()
    else if (otherMember?.username) openProfile(otherMember.username)
    else onInfo?.()
  }
  const headerTapLabel = conv?.is_group
    ? 'Group info'
    : otherMember
      ? `View ${otherMember.display_name || otherMember.username}'s profile`
      : 'Contact info'
  const members = conv?.members || []
  const isOnline = conv && !conv.is_group && members.some(m => m.user_id !== currentUserId && m.is_online)
  const subtitle = conv?.is_group
    ? `${members.length} members`
    : isOnline
      ? 'Online'
      : conv
        ? formatLastSeen(members.find(m => m.user_id !== currentUserId)?.last_seen, false)
        : ''

  return (
    <header className="chat-header">
      {/* Back button - mobile only */}
      {onBack && (
        <button onClick={onBack} className="chat-header-back" aria-label="Back" title="Back">
          <ArrowLeft className="w-5 h-5" />
        </button>
      )}

      {/* Avatar + Info — one 44px+ tap target (Phase 28) */}
      <button
        type="button"
        onClick={headerTap}
        aria-label={headerTapLabel}
        title={headerTapLabel}
        className="flex items-center gap-2 min-w-0 flex-1 min-h-[44px] text-left rounded-xl"
      >
        <div className="chat-header-avatar">
          {conv?.avatar_url ? (
            <img src={conv.avatar_url} alt="" />
          ) : (
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ background: 'linear-gradient(135deg, var(--accent-primary), var(--accent-secondary))' }}
            >
              {conv?.is_group ? (
                <Users className="w-4 h-4 text-white" />
              ) : (
                <span className="text-sm font-bold text-white">{initials(title)}</span>
              )}
            </div>
          )}
        </div>
        <div className="chat-header-info">
          <h1 className="chat-header-name" title={title || undefined}>{title}</h1>
          <span className={`chat-header-status ${isOnline ? 'online' : ''}`} title={subtitle || undefined}>
            {isOnline ? 'Online' : subtitle}
          </span>
        </div>
      </button>

      {/* Action buttons: core actions inline, everything else in one menu
          so narrow (phone) headers never crush the title. */}
      <div className="flex items-center gap-1 flex-shrink-0">
        {onSearch && (
          <button onClick={onSearch} className="btn-icon chat-header-search" aria-label="Search messages" title="Search messages">
            <Search className="w-[18px] h-[18px]" />
          </button>
        )}
        {onCall && (
          <button onClick={() => onCall('voice')} className="btn-icon" aria-label="Voice call" title="Voice call">
            <Phone className="w-[18px] h-[18px]" />
          </button>
        )}
        {onCall && (
          <button onClick={() => onCall('video')} className="btn-icon" aria-label="Video call" title="Video call">
            <Video className="w-[18px] h-[18px]" />
          </button>
        )}
        <div className="relative">
          <button
            ref={menuBtnRef}
            onClick={(e) => { setMenuFromKeyboard(e.detail === 0); setShowMenu(v => !v) }}
            className="btn-icon"
            aria-label="More options"
            title="More options"
            aria-haspopup="menu"
            aria-expanded={showMenu}
          >
            <MoreVertical className="w-[18px] h-[18px]" />
          </button>
          <AnchoredMenu
            open={showMenu}
            anchorRef={menuBtnRef}
            onClose={close}
            ariaLabel="Conversation options"
            menuWidth={208}
            preferredHeight={640}
            autoFocusFirst={menuFromKeyboard}
          >
            {onSearch && (
              <button role="menuitem" onClick={fire(onSearch)} className="chat-header-menu-search w-full text-left px-3 py-2 hover:bg-muted items-center gap-2.5 min-h-[44px]">
                <Search className="w-4 h-4 text-primary" />
                Search messages
              </button>
            )}
            {menuItems.map(({ label, icon: Icon, run }) => (
                  <button key={label} role="menuitem" onClick={fire(run)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Icon className="w-4 h-4 text-primary" />
                    {label}
                  </button>
                ))}
                {menuItems.length > 0 && extrasItems.length > 0 && <div className="border-t my-1" />}
                {extrasItems.map(({ key, label, icon: Icon }) => (
                  <button key={key} role="menuitem" onClick={fire(() => onExtras?.(key))} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                    <Icon className="w-4 h-4 text-primary" />
                    {label}
                  </button>
                ))}
                {onInfo && (
                  <>
                    <div className="border-t my-1" />
                    <button role="menuitem" onClick={fire(onInfo)} className="w-full text-left px-3 py-2 hover:bg-muted flex items-center gap-2.5 min-h-[44px]">
                      <Info className="w-4 h-4 text-primary" />
                      {conv?.is_group ? 'Group info' : 'Contact info'}
                    </button>
                  </>
                )}
          </AnchoredMenu>
        </div>
      </div>
    </header>
  )
}
