/**
 * Phase 26.1 — Tamil main navigation.
 *
 * Tamil coverage so far: Settings chrome (WhatsAppSettings) + the main
 * navigation labels/aria here. The rest of the app is still English;
 * the Language row in Settings says exactly that. Unknown languages
 * fall back to English.
 */

export type NavTabId = 'chats' | 'status' | 'calls' | 'communities' | 'channels' | 'ai'

export const NAV_LABELS: Record<'en' | 'ta', Record<NavTabId, string>> = {
  en: {
    chats: 'Chats',
    status: 'Status',
    calls: 'Calls',
    communities: 'Communities',
    channels: 'Channels',
    ai: 'AI',
  },
  ta: {
    chats: 'அரட்டைகள்',
    status: 'நிலை',
    calls: 'அழைப்புகள்',
    communities: 'சமூகங்கள்',
    channels: 'சேனல்கள்',
    ai: 'AI',
  },
}

export const NAV_STRINGS: Record<'en' | 'ta', { mainNavigation: string; unread: string }> = {
  en: { mainNavigation: 'Main navigation', unread: 'unread' },
  ta: { mainNavigation: 'முதன்மை வழிசெலுத்தல்', unread: 'படிக்காதவை' },
}

function langKey(lang: string | null | undefined): 'en' | 'ta' {
  return lang === 'ta' ? 'ta' : 'en'
}

export function navLabel(tab: NavTabId, lang: string | null | undefined): string {
  return NAV_LABELS[langKey(lang)][tab]
}

export function mainNavigationLabel(lang: string | null | undefined): string {
  return NAV_STRINGS[langKey(lang)].mainNavigation
}

/** Accessible name for a nav item, e.g. "Chats, 3 unread" / Tamil twin. */
export function navAriaLabel(
  tab: NavTabId,
  badge: number | null | undefined,
  lang: string | null | undefined,
): string {
  const label = navLabel(tab, lang)
  return badge && badge > 0 ? `${label}, ${badge} ${NAV_STRINGS[langKey(lang)].unread}` : label
}
