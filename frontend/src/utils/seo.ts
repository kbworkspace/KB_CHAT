/**
 * Client-side route SEO: keeps document.title, description, canonical, robots,
 * Open Graph and Twitter tags in sync with React Router navigation.
 *
 * The initial HTML response is rendered per route by the backend
 * (backend/app/seo.py) so non-JS crawlers get the same metadata; keep both
 * route tables in sync.
 */

export const SITE_URL = 'https://kb-chat-1.onrender.com'
export const SITE_NAME = 'Kronizen'
export const DEFAULT_TITLE = 'Kronizen — Connect. Chat. Share.'
export const DEFAULT_DESCRIPTION =
  'Kronizen — fast, private messaging for web and Android. Real-time 1-1 and group chat, voice notes, polls, statuses, calls, channels and communities.'
export const INDEXABLE_ROBOTS =
  'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'
export const NOINDEX_ROBOTS = 'noindex, nofollow'

type RouteSeo = {
  title: string
  description: string
}

const INDEXABLE_ROUTES: Record<string, RouteSeo> = {
  '/': { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION },
  '/login': {
    title: 'Log in — Kronizen',
    description:
      'Sign in to Kronizen to continue your chats, calls, channels and communities on web and Android.',
  },
  '/signup': {
    title: 'Create your free Kronizen account — chat on web and Android',
    description:
      'Join Kronizen for free: real-time messaging, groups, voice notes, calls, statuses, polls, channels and communities. No ads, no trackers.',
  },
}

// Private app routes: noindex, but still a useful tab title.
const APP_TITLES: Record<string, string> = {
  '/chat': 'Chats — Kronizen',
  '/ai': 'Kronizen AI',
  '/settings': 'Settings — Kronizen',
  '/admin': 'Admin — Kronizen',
  '/forgot-password': 'Reset password — Kronizen',
}

export function normalizePath(pathname: string): string {
  const clean = (pathname || '/').split(/[?#]/)[0].replace(/^\/+|\/+$/g, '')
  return '/' + clean
}

export function seoForPath(pathname: string): RouteSeo & {
  indexable: boolean
  canonical: string
  robots: string
} {
  const key = normalizePath(pathname)
  const known = INDEXABLE_ROUTES[key]
  if (known) {
    return {
      ...known,
      indexable: true,
      canonical: key === '/' ? `${SITE_URL}/` : `${SITE_URL}${key}`,
      robots: INDEXABLE_ROBOTS,
    }
  }

  let title = APP_TITLES[key] || DEFAULT_TITLE
  if (key.startsWith('/u/')) title = 'Profile — Kronizen'
  if (key.startsWith('/join/')) title = 'Join a chat — Kronizen'
  if (key.startsWith('/channel/')) title = 'Channel — Kronizen'
  if (key.startsWith('/community-invite/')) title = 'Community invite — Kronizen'
  if (key.startsWith('/call/')) title = 'Call — Kronizen'
  return {
    title,
    description: DEFAULT_DESCRIPTION,
    indexable: false,
    canonical: `${SITE_URL}/`,
    robots: NOINDEX_ROBOTS,
  }
}

function setMeta(attr: 'name' | 'property', key: string, content: string): void {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`)
  if (!el) {
    el = document.createElement('meta')
    el.setAttribute(attr, key)
    document.head.appendChild(el)
  }
  el.setAttribute('content', content)
}

export function applyRouteSeo(pathname: string): void {
  if (typeof document === 'undefined') return
  const seo = seoForPath(pathname)
  document.title = seo.title
  setMeta('name', 'description', seo.description)
  setMeta('name', 'robots', seo.robots)
  setMeta('property', 'og:title', seo.title)
  setMeta('property', 'og:description', seo.description)
  setMeta('property', 'og:url', seo.canonical)
  setMeta('name', 'twitter:title', seo.title)
  setMeta('name', 'twitter:description', seo.description)
  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
  if (!canonical) {
    canonical = document.createElement('link')
    canonical.rel = 'canonical'
    document.head.appendChild(canonical)
  }
  canonical.setAttribute('href', seo.canonical)
}
