/**
 * Phase 43 — main navigation labels are English only.
 * Stored legacy language values fall back to English so old settings
 * never break or resurrect removed labels.
 */

export type NavTabId = 'chats' | 'status' | 'calls' | 'communities' | 'channels' | 'ai'

export const NAV_LABELS: Record<'en', Record<NavTabId, string>> = {
  en: {
    chats: 'Chats',
    status: 'Status',
    calls: 'Calls',
    communities: 'Communities',
    channels: 'Channels',
    ai: 'AI',
  },
}

export const NAV_STRINGS: Record<'en', { mainNavigation: string; unread: string }> = {
  en: { mainNavigation: 'Main navigation', unread: 'unread' },
}

function langKey(_lang: string | null | undefined): 'en' {
  return 'en'
}

export function navLabel(tab: NavTabId, lang: string | null | undefined): string {
  return NAV_LABELS[langKey(lang)][tab]
}

export function mainNavigationLabel(lang: string | null | undefined): string {
  return NAV_STRINGS[langKey(lang)].mainNavigation
}

/** Accessible name for a nav item, e.g. "Chats, 3 unread". */
export function navAriaLabel(
  tab: NavTabId,
  badge: number | null | undefined,
  lang: string | null | undefined,
): string {
  const label = navLabel(tab, lang)
  return badge && badge > 0 ? `${label}, ${badge} ${NAV_STRINGS[langKey(lang)].unread}` : label
}
