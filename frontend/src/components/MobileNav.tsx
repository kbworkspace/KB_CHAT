import { useEffect } from 'react'
import { MessageSquare, Radio, Phone, Network, Megaphone, Sparkles, Trophy, Star } from 'lucide-react'
import { swipeTabHandlers } from '../utils/motion'
import { prefetchNavTab, scheduleIdlePanelPrefetch } from '../utils/prefetchPanels'
import { BrandLogo } from './BrandLogo'
import { useSettingsStore } from '../store/settings'
import { mainNavigationLabel, navAriaLabel, navLabel } from '../utils/i18n'

export type NavTab = 'chats' | 'status' | 'calls' | 'communities' | 'channels' | 'ai'

type NavProps = {
  active: NavTab | null
  onTabChange: (tab: NavTab) => void
  unreadCounts?: Record<string, number>
  // Phase 34.2: desktop-only panel entries (mobile reaches Leaderboard
  // via the header trophy and Highlights via More options; desktop had
  // neither surface, so both panels were undiscoverable there).
  onLeaderboard?: () => void
  onHighlights?: () => void
}

// One source of truth for the main sections: the mobile bottom bar and the
// desktop rail render the same items, order, labels and badges. `label`
// stays the English name; Phase 26.1 renders the visible label/aria/title
// through utils/i18n (English labels; legacy stored values fall back).
// ChatPage
// mounts exactly one of them (desktop >= 1024px, bottom bar below that), so
// no breakpoint ever exposes two main navigations.
export const NAV_TABS: { id: NavTab; icon: typeof MessageSquare; label: string }[] = [
  { id: 'chats', icon: MessageSquare, label: 'Chats' },
  { id: 'status', icon: Radio, label: 'Status' },
  { id: 'calls', icon: Phone, label: 'Calls' },
  { id: 'communities', icon: Network, label: 'Communities' },
  { id: 'channels', icon: Megaphone, label: 'Channels' },
  { id: 'ai', icon: Sparkles, label: 'AI' },
]

// Phase 19: panels are code-split chunks now. Warm the destination chunk
// on intent (hover/focus/touch precede the click) and warm the nav panels
// once on idle after mount, so first tap doesn't wait on a download.
// Prefetch is fire-and-forget and deduped in utils/prefetchPanels; it
// never blocks or changes the click itself.
function useIdlePanelPrefetch() {
  useEffect(() => scheduleIdlePanelPrefetch(), [])
}

function prefetchHandlers(tab: NavTab) {
  const warm = () => prefetchNavTab(tab)
  return { onMouseEnter: warm, onFocus: warm, onTouchStart: warm }
}

function badgeFor(tab: NavTab, unreadCounts?: Record<string, number>) {
  const badge = unreadCounts?.[tab]
  return badge && badge > 0 ? badge : null
}

export function MobileNav({ active, onTabChange, unreadCounts }: NavProps) {
  useIdlePanelPrefetch()
  const lang = useSettingsStore((s) => s.app_language)
  const activeIndex = Math.max(0, NAV_TABS.findIndex((t) => t.id === active))
  // Phase 15: swipe the bar left/right to move between sections.
  // Tapping a tab remains the primary control; swipe never wraps.
  const swipe = swipeTabHandlers(activeIndex, NAV_TABS.length, (i) => onTabChange(NAV_TABS[i].id))
  return (
    <nav className="bottom-nav" aria-label={mainNavigationLabel(lang)} {...swipe}>
      <div className="flex items-stretch" style={{ height: 'var(--bottom-nav-height)' }}>
        {NAV_TABS.map(tab => {
          const Icon = tab.icon
          const isActive = active === tab.id
          const badge = badgeFor(tab.id, unreadCounts)
          return (
            <button
              key={tab.id}
              type="button"
              data-nav-tab={tab.id}
              onClick={() => onTabChange(tab.id)}
              {...prefetchHandlers(tab.id)}
              className={`bottom-nav-item ${isActive ? 'active' : ''}`}
              aria-label={navAriaLabel(tab.id, badge, lang)}
              aria-current={isActive ? 'page' : undefined}
            >
              {isActive && <div className="bottom-nav-active-wash" aria-hidden="true" />}
              {isActive && <div className="bottom-nav-active-bar" aria-hidden="true" />}
              <Icon className="bottom-nav-icon" aria-hidden="true" />
              <span>{navLabel(tab.id, lang)}</span>
              {badge && (
                <span key={badge} className="bottom-nav-badge phase15-badge-pop" aria-hidden="true">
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

// Desktop equivalent of the bottom bar (Phase 9.2): a slim labelled rail.
// Labels are always visible (never tooltip-only); the title is a bonus.
// Rendered only at >= 1024px by ChatPage, with CSS as a second guard.
export function DesktopNav({ active, onTabChange, unreadCounts, onLeaderboard, onHighlights }: NavProps) {
  useIdlePanelPrefetch()
  const lang = useSettingsStore((s) => s.app_language)
  return (
    <nav className="desktop-nav" aria-label={mainNavigationLabel(lang)}>
      <div className="desktop-nav-brand" aria-hidden="true"><BrandLogo size={40} /></div>
      <div className="desktop-nav-list">
        {NAV_TABS.map(tab => {
          const Icon = tab.icon
          const isActive = active === tab.id
          const badge = badgeFor(tab.id, unreadCounts)
          return (
            <button
              key={tab.id}
              type="button"
              data-nav-tab={tab.id}
              onClick={() => onTabChange(tab.id)}
              {...prefetchHandlers(tab.id)}
              className={`desktop-nav-item ${isActive ? 'active' : ''}`}
              title={navLabel(tab.id, lang)}
              aria-label={navAriaLabel(tab.id, badge, lang)}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon className="desktop-nav-icon" aria-hidden="true" />
              <span className="desktop-nav-label">{navLabel(tab.id, lang)}</span>
              {badge && (
                <span key={badge} className="desktop-nav-badge phase15-badge-pop" aria-hidden="true">
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </button>
          )
        })}
        {(onLeaderboard || onHighlights) && (
          <>
            <div className="desktop-nav-divider" aria-hidden="true" />
            {onLeaderboard && (
              <button type="button" data-nav-action="leaderboard" onClick={onLeaderboard} className="desktop-nav-item" title="Leaderboard" aria-label="Leaderboard">
                <Trophy className="desktop-nav-icon" aria-hidden="true" />
                <span className="desktop-nav-label">Leaderboard</span>
              </button>
            )}
            {onHighlights && (
              <button type="button" data-nav-action="highlights" onClick={onHighlights} className="desktop-nav-item" title="Highlights" aria-label="Highlights">
                <Star className="desktop-nav-icon" aria-hidden="true" />
                <span className="desktop-nav-label">Highlights</span>
              </button>
            )}
          </>
        )}
      </div>
    </nav>
  )
}
