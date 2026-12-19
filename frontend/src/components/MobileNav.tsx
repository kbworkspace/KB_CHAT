import { MessageSquare, Radio, Phone, Network, Megaphone, Sparkles } from 'lucide-react'

type NavTab = 'chats' | 'status' | 'calls' | 'communities' | 'channels' | 'ai'

export function MobileNav({ active, onTabChange, unreadCounts }: {
  active: NavTab | null
  onTabChange: (tab: NavTab) => void
  unreadCounts?: Record<string, number>
}) {
  const tabs: { id: NavTab; icon: typeof MessageSquare; label: string; badge?: number }[] = [
    { id: 'chats', icon: MessageSquare, label: 'Chats', badge: unreadCounts?.chats },
    { id: 'status', icon: Radio, label: 'Status', badge: unreadCounts?.status },
    { id: 'calls', icon: Phone, label: 'Calls', badge: unreadCounts?.calls },
    { id: 'communities', icon: Network, label: 'Communities' },
    { id: 'channels', icon: Megaphone, label: 'Channels' },
    { id: 'ai', icon: Sparkles, label: 'AI' }
  ]

  return (
    <nav className="bottom-nav" aria-label="Main navigation">
      <div className="flex items-stretch" style={{ height: 'var(--bottom-nav-height)' }}>
        {tabs.map(tab => {
          const Icon = tab.icon
          const isActive = active === tab.id
          const badge = tab.badge && tab.badge > 0 ? tab.badge : null
          return (
            <button
              key={tab.id}
              onClick={() => onTabChange(tab.id)}
              className={`bottom-nav-item ${isActive ? 'active' : ''}`}
              aria-label={badge ? `${tab.label}, ${badge} unread` : tab.label}
              aria-current={isActive ? 'page' : undefined}
            >
              {isActive && <div className="bottom-nav-active-wash" aria-hidden="true" />}
              {isActive && <div className="bottom-nav-active-bar" aria-hidden="true" />}
              <Icon className="bottom-nav-icon" />
              <span>{tab.label}</span>
              {badge && (
                <span className="bottom-nav-badge" aria-hidden="true">
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </nav>
  )
}
