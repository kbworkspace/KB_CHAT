import { beforeEach, describe, expect, it } from 'vitest'
import {
  applyRouteSeo,
  normalizePath,
  seoForPath,
  DEFAULT_TITLE,
  NOINDEX_ROBOTS,
  SITE_URL,
} from '../seo'

describe('route SEO', () => {
  it('normalizes paths with trailing slashes and query/hash', () => {
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('')).toBe('/')
    expect(normalizePath('/login/')).toBe('/login')
    expect(normalizePath('/chat?x=1#top')).toBe('/chat')
  })

  it('public marketing/auth routes are indexable with self-canonical', () => {
    const home = seoForPath('/')
    expect(home.indexable).toBe(true)
    expect(home.title).toBe(DEFAULT_TITLE)
    expect(home.canonical).toBe(`${SITE_URL}/`)
    expect(home.robots).toContain('index, follow')

    const login = seoForPath('/login')
    expect(login.indexable).toBe(true)
    expect(login.canonical).toBe(`${SITE_URL}/login`)

    const signup = seoForPath('/signup/')
    expect(signup.indexable).toBe(true)
    expect(signup.canonical).toBe(`${SITE_URL}/signup`)
  })

  it('private and unknown routes are noindex with a safe canonical', () => {
    for (const path of ['/chat', '/ai', '/settings', '/admin', '/u/alice', '/join/abc', '/nope']) {
      const seo = seoForPath(path)
      expect(seo.indexable, path).toBe(false)
      expect(seo.robots, path).toBe(NOINDEX_ROBOTS)
      expect(seo.canonical, path).toBe(`${SITE_URL}/`)
    }
    expect(seoForPath('/chat').title).toBe('Chats — Kronizen')
    expect(seoForPath('/u/alice').title).toBe('Profile — Kronizen')
  })

  it('applyRouteSeo updates and creates head tags in place', () => {
    document.head.innerHTML =
      '<title>old</title><meta name="description" content="old" /><link rel="canonical" href="https://old.example/" />'
    applyRouteSeo('/signup')
    expect(document.title).toBe('Create your free Kronizen account — chat on web and Android')
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toContain('Join Kronizen')
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain('index, follow')
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${SITE_URL}/signup`)
    expect(document.head.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(`${SITE_URL}/signup`)

    applyRouteSeo('/chat')
    expect(document.title).toBe('Chats — Kronizen')
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe(NOINDEX_ROBOTS)
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(`${SITE_URL}/`)
  })
})
