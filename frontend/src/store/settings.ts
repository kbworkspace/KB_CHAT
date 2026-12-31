import { create } from 'zustand'
import { settingsApi } from '../services/api'
import { isAutoWriting, isThemeAutoOn, setThemeAutoOn } from '../utils/wallpapers'

/**
 * Settings architecture (single source of truth).
 *
 * Every key below is FUNCTIONAL — each one has a documented consumer:
 *
 *  appearance
 *   theme               -> applyTheme(): data-theme + dark class        (server)
 *   accent_color        -> applyAccent(): --primary + kb_setting        (server)
 *   chat_wallpaper      -> ChatView wallpaperStyle()                   (server)
 *   chat_font_size      -> ChatView data-fontsize + index.css rules     (local)
 *   message_density     -> ChatView data-density + index.css rules      (local)
 *  notifications
 *   message_notifications -> master gate in chat.ts message.new handler (server)
 *   sound_enabled       -> playPing() in same handler                   (server)
 *   vibrate_enabled     -> vibrateNewMessage() in same handler          (local)
 *   desktop_notifications -> Notification popup + push register/unreg   (server)
 *   is_muted (DND)      -> kills sound+vibrate+desktop in handler       (server)
 *   notification_previews -> popup body + offline push title/body     (server)
 *   media_upload_quality  -> photo downscale in uploadApi.upload      (server)
 *  privacy (server; enforced backend-side in users/extended/WS receipts)
 *   online_status_visible, last_seen_visible, read_receipts,
 *   silence_unknown_callers (auto-decline in calls.py start),
 *   group_add_privacy (direct-add gate in services/groups.py)
 *  chat
 *   enter_to_send       -> MessageComposer key handling                 (server)
 *   media_auto_download -> MessageBubble tap-to-load placeholders       (server)
 *   typing_indicators   -> send + display typing events                 (local)
 *   link_previews       -> LinkPreview unfurl in MessageBubble          (local)
 *  misc
 *   app_language        -> LanguagePicker selection                     (local)
 *
 * Scope "server" = persisted via PATCH /api/settings (needs a backend
 * column). Scope "local" = this-device only, localStorage, never sent.
 * Adding a server setting requires a backend column + API field; adding a
 * local one is just defaults + LOCAL_KEYS + a consumer.
 */

export type Theme = 'light' | 'dark' | 'system'

/** Phase 43: removed app languages migrate to English, never break. */
export function normalizeAppLanguage(lang: unknown): string {
  return lang === 'ta' ? 'en' : typeof lang === 'string' && lang ? lang : 'en'
}
export type ChatFontSize = 'small' | 'medium' | 'large'
export type MessageDensity = 'comfortable' | 'compact'
export type BubbleStyle = 'cozy' | 'sharp' | 'cloud' | 'pop'
export type Visibility = 'everyone' | 'contacts' | 'nobody'

export interface UserSettings {
  theme: Theme
  accent_color: string
  chat_wallpaper: string
  chat_font_size: ChatFontSize
  message_density: MessageDensity
  bubble_style: BubbleStyle
  message_notifications: boolean
  sound_enabled: boolean
  sound_tone: string
  vibrate_enabled: boolean
  desktop_notifications: boolean
  is_muted: boolean
  notification_previews: boolean
  online_status_visible: Visibility
  read_receipts: boolean
  last_seen_visible: Visibility
  silence_unknown_callers: boolean
  group_add_privacy: Visibility
  enter_to_send: boolean
  media_auto_download: boolean
  typing_indicators: boolean
  link_previews: boolean
  default_disappearing: number | null
  app_language: string
  // Phase 14 accessibility (device-only, real local effect)
  reduce_motion: boolean
  reduce_transparency: boolean
  larger_text: boolean
  // Phase 15 motion intensity (device-only): calm / standard / expressive
  motion_intensity: 'calm' | 'standard' | 'expressive'
  // Phase 26 (server): per-category notifications + quiet hours
  notif_groups: boolean
  notif_channels: boolean
  notif_communities: boolean
  notif_status: boolean
  notif_calls: boolean
  notif_mentions: boolean
  quiet_hours_enabled: boolean
  quiet_start: string
  quiet_end: string
  quiet_utc_offset: number
  // Phase 26 (server): default status audience, split profile visibility
  // (null = inherit profile_visibility), data saver
  status_default_audience: string
  profile_photo_visibility: Visibility | null
  about_visibility: Visibility | null
  data_saver: boolean
  // Phase 26.1 (server): photo upload quality (standard downscales)
  media_upload_quality: 'standard' | 'original'
  // Phase 26 (device-only): high contrast
  high_contrast: boolean
}

const defaults: UserSettings = {
  // Phase 18: new users start on the approved dark look; a stored
  // Light/System choice (local or server) is always preserved.
  theme: 'dark',
  accent_color: 'violet',
  chat_wallpaper: 'default',
  chat_font_size: 'medium',
  message_density: 'comfortable',
  bubble_style: 'cozy',
  message_notifications: true,
  sound_enabled: true,
  sound_tone: 'blip',
  vibrate_enabled: true,
  desktop_notifications: false,
  is_muted: false,
  notification_previews: true,
  online_status_visible: 'everyone',
  read_receipts: true,
  last_seen_visible: 'everyone',
  silence_unknown_callers: false,
  group_add_privacy: 'everyone',
  enter_to_send: true,
  media_auto_download: true,
  default_disappearing: null,
  typing_indicators: true,
  link_previews: true,
  app_language: 'en',
  reduce_motion: false,
  reduce_transparency: false,
  larger_text: false,
  motion_intensity: 'standard',
  notif_groups: true,
  notif_channels: true,
  notif_communities: true,
  notif_status: true,
  notif_calls: true,
  notif_mentions: true,
  quiet_hours_enabled: false,
  quiet_start: '22:00',
  quiet_end: '07:00',
  quiet_utc_offset: 0,
  status_default_audience: 'contacts',
  profile_photo_visibility: null,
  about_visibility: null,
  data_saver: false,
  media_upload_quality: 'standard',
  high_contrast: false,
}

/** Keys with a backend column (sent to PATCH /api/settings). */
export const SERVER_KEYS = new Set<keyof UserSettings>([
  'theme',
  'accent_color',
  'chat_wallpaper',
  'message_notifications',
  'sound_enabled',
  'desktop_notifications',
  'is_muted',
  'notification_previews',
  'online_status_visible',
  'read_receipts',
  'last_seen_visible',
  'silence_unknown_callers',
  'group_add_privacy',
  'enter_to_send',
  'media_auto_download',
  'default_disappearing',
  // Phase 26: typing_indicators moved local -> server (server-enforced),
  // plus category/quiet-hours/privacy/data-saver keys.
  'typing_indicators',
  'notif_groups',
  'notif_channels',
  'notif_communities',
  'notif_status',
  'notif_calls',
  'notif_mentions',
  'quiet_hours_enabled',
  'quiet_start',
  'quiet_end',
  'quiet_utc_offset',
  'status_default_audience',
  'profile_photo_visibility',
  'about_visibility',
  'data_saver',
  'media_upload_quality',
])

const localKey = (k: keyof UserSettings) => `kb_setting_${k}`

function readLocal<K extends keyof UserSettings>(k: K): UserSettings[K] | null {
  try {
    const raw = localStorage.getItem(localKey(k))
    if (raw != null) return JSON.parse(raw) as UserSettings[K]
  } catch {}
  return null
}

function writeLocal(k: keyof UserSettings, v: unknown) {
  try {
    localStorage.setItem(localKey(k), JSON.stringify(v))
  } catch {}
}

export type ResolvedTheme = 'light' | 'dark'

/** Phase 18 — resolve a stored preference to the painted theme.
 * Unknown/missing values fall back to dark (the approved default look),
 * never to the OS, so only an explicit System choice follows the OS. */
export function resolveTheme(theme: string | null | undefined, systemDark: boolean): ResolvedTheme {
  if (theme === 'light') return 'light'
  if (theme === 'system') return systemDark ? 'dark' : 'light'
  return 'dark'
}

let systemThemeQuery: MediaQueryList | null = null
let systemThemeListener: ((e: MediaQueryListEvent) => void) | null = null
let lastThemePref: string = 'dark'
let lastAccentColor: string = 'violet'

/**
 * Single writer for the painted theme: html[data-theme] (index.css light
 * tokens key off it), the legacy .dark class (Tailwind dark: variants and
 * the emoji picker read it), color-scheme (scrollbars/form controls) and
 * the browser-chrome theme-color. A System preference subscribes to
 * prefers-color-scheme so OS flips repaint live; any other preference
 * unsubscribes. Accent vars are re-derived for the resolved mode so
 * accent text stays readable on light surfaces.
 */
export function applyTheme(theme: string, accentColor?: string) {
  lastThemePref = theme
  if (accentColor) lastAccentColor = accentColor
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  const resolved = resolveTheme(theme, query.matches)
  const root = document.documentElement
  root.dataset.theme = resolved
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'dark' ? '#06060e' : '#f5f5f7')
  if (theme === 'system') {
    if (systemThemeQuery !== query || !systemThemeListener) {
      if (systemThemeQuery && systemThemeListener) {
        systemThemeQuery.removeEventListener?.('change', systemThemeListener)
      }
      systemThemeListener = () => applyTheme('system')
      systemThemeQuery = query
      query.addEventListener?.('change', systemThemeListener)
    }
  } else if (systemThemeQuery && systemThemeListener) {
    systemThemeQuery.removeEventListener?.('change', systemThemeListener)
    systemThemeQuery = null
    systemThemeListener = null
  }
  applyAccent(lastAccentColor)
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  s /= 100
  l /= 100
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0, g = 0, b = 0
  if (h < 60) { r = c; g = x }
  else if (h < 120) { r = x; g = c }
  else if (h < 180) { g = c; b = x }
  else if (h < 240) { g = x; b = c }
  else if (h < 300) { r = x; b = c }
  else { r = c; b = x }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

/** Relative luminance (0..1) for picking readable text on the accent. */
function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

interface AccentHsl { h: number; s: number; l: number }

const ACCENT_HUES: Record<string, AccentHsl> = {
  violet: { h: 221, s: 83, l: 53 },
  blue: { h: 217, s: 91, l: 60 },
  emerald: { h: 142, s: 76, l: 36 },
  rose: { h: 346, s: 77, l: 49 },
  amber: { h: 38, s: 92, l: 50 },
  indigo: { h: 263, s: 70, l: 50 },
  crimson: { h: 348, s: 83, l: 47 },
  cyan: { h: 190, s: 90, l: 45 },
  fuchsia: { h: 292, s: 84, l: 60 },
  gold: { h: 45, s: 93, l: 47 },
}

/**
 * Derive the whole accent family (primary, secondary, complements, glows,
 * contrast text) from one hue id. Pure — usable for the global theme AND
 * per-conversation overrides.
 */
export function getAccentVars(color: string, mode: ResolvedTheme = 'dark'): Record<string, string> {
  const base = ACCENT_HUES[color] || ACCENT_HUES.violet
  // Light surfaces: the same hues at dark-mode lightness (amber/cyan/gold
  // especially) fail as text on white, so the text-facing family is
  // darkened while --primary fills keep the chosen hue.
  const P = mode === 'light' ? { ...base, l: Math.min(base.l, 40) } : base
  const rot = (h: number, d: number) => (h + d + 360) % 360
  const S = { h: rot(P.h, 18), s: Math.max(P.s - 16, 42), l: mode === 'light' ? Math.min(P.l + 2, 38) : Math.min(P.l + 3, 58) }
  const T = { h: rot(P.h, 36), s: Math.min(Math.max(P.s - 18, 48), 64), l: mode === 'light' ? 32 : Math.max(72, Math.min(P.l + 16, 82)) }
  const C = { h: rot(P.h, 180), s: P.s, l: mode === 'light' ? Math.min(P.l, 34) : P.l }
  const Pi = { h: rot(P.h, 300), s: P.s, l: mode === 'light' ? Math.min(P.l, 38) : P.l }
  const tri = (c: AccentHsl) => `${c.h} ${c.s}% ${c.l}%`
  const hsl = (c: AccentHsl) => `hsl(${c.h} ${c.s}% ${c.l}%)`
  const hsla = (c: AccentHsl, a: number) => `hsla(${c.h}, ${c.s}%, ${c.l}%, ${a})`
  const rgb = (c: AccentHsl) => hslToRgb(c.h, c.s, c.l).join(', ')
  return {
    '--primary': tri(base),
    '--ring': tri(P),
    '--accent-primary': hsl(P),
    '--accent-secondary': hsl(S),
    '--accent-tertiary': hsl(T),
    '--accent-rgb': rgb(P),
    '--accent-secondary-rgb': rgb(S),
    '--cyan': hsl(C),
    '--cyan-rgb': rgb(C),
    '--pink': hsl(Pi),
    '--pink-rgb': rgb(Pi),
    '--accent-glow': hsla(P, 0.1),
    '--accent-subtle': hsla(P, 0.09),
    '--border-accent': hsla(P, 0.3),
    '--cyan-glow': hsla(C, 0.08),
    '--pink-glow': hsla(Pi, 0.08),
    // Readable text on top of the accent (white, or near-black for light accents like gold).
    '--accent-contrast': luminance(hslToRgb(base.h, base.s, base.l)) > 0.35 ? '#1a1204' : '#ffffff',
  }
}

/**
 * Single writer for the whole accent family: every accent-colored surface
 * (buttons, bubbles, gradients, glows, rings, cyan/pink pops) derives from
 * the chosen hue, so theme packs recolor the entire app.
 */
function applyAccent(color: string) {
  lastAccentColor = color
  const mode: ResolvedTheme =
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
      ? 'light'
      : 'dark'
  const vars = getAccentVars(color, mode)
  const root = document.documentElement.style
  for (const [k, v] of Object.entries(vars)) root.setProperty(k, v)
}

/**
 * Phase 14 accessibility preferences (device-only). Applied as data
 * attributes on the html element; index.css keys motion, transparency
 * and text-size rules off them. OS preferences still apply via media
 * queries — these toggles only ever add reduction, never remove it.
 */
export function applyAccessibilityPrefs(prefs: {
  reduce_motion: boolean
  reduce_transparency: boolean
  larger_text: boolean
  high_contrast?: boolean
  // Phase 15 motion intensity (device-only): calm / standard / expressive
  motion_intensity: 'calm' | 'standard' | 'expressive'
}) {
  const root = document.documentElement
  root.dataset.reduceMotion = String(!!prefs.reduce_motion)
  root.dataset.reduceTransparency = String(!!prefs.reduce_transparency)
  root.dataset.largerText = String(!!prefs.larger_text)
  root.dataset.highContrast = String(!!prefs.high_contrast)
  root.dataset.motionIntensity = prefs.motion_intensity || 'standard'
}

/** Per-conversation accent overrides: { [convId]: accentId }. Absent =
 * follow the global theme accent. Local only (never synced). */
const CONV_ACCENT_KEY = 'kb_accent_conv'

export function getConvAccent(convId: number | null | undefined): string | null {
  if (convId == null) return null
  try {
    const raw = localStorage.getItem(CONV_ACCENT_KEY)
    const map = raw ? JSON.parse(raw) : {}
    const v = map && typeof map === 'object' ? map[String(convId)] : null
    return typeof v === 'string' && ACCENT_HUES[v] ? v : null
  } catch {
    return null
  }
}

export function setConvAccent(convId: number, accentId: string | null): void {
  try {
    const raw = localStorage.getItem(CONV_ACCENT_KEY)
    const map = raw ? JSON.parse(raw) : {}
    const m = map && typeof map === 'object' ? map : {}
    if (!accentId || !ACCENT_HUES[accentId]) delete m[String(convId)]
    else m[String(convId)] = accentId
    localStorage.setItem(CONV_ACCENT_KEY, JSON.stringify(m))
  } catch {}
}

/** Push lifecycle follows the desktop toggle (shared by Panel + Page). */
function applyDesktopPref(enabled: boolean) {
  import('../utils/push')
    .then((m) => {
      if (enabled) { m.initWebPush({ desktop: true }); m.initNativePush({ requestPermission: true }) }
      else m.unregisterWebPush()
    })
    .catch(() => {})
}

interface SettingsState extends UserSettings {
  loading: boolean
  init: () => Promise<void>
  update: (patch: Partial<UserSettings>) => Promise<boolean>
  setLocal: (patch: Partial<UserSettings>) => void
  /** Phase 49: adopt values another Settings surface already saved
   * server-side (Privacy Center) without re-PATCHing them. */
  syncFromServer: (patch: Partial<UserSettings>) => void
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  ...defaults,
  loading: false,

  init: async () => {
    // 1. Local cache first (instant, offline-safe) for every key.
    const cached: Partial<UserSettings> = {}
    for (const k of Object.keys(defaults) as (keyof UserSettings)[]) {
      const v = readLocal(k)
      if (v !== null) (cached as any)[k] = v
    }
    // One-time migration from pre-restructure keys.
    if (cached.accent_color == null) {
      const legacy = localStorage.getItem('kb_accent')
      if (legacy) cached.accent_color = legacy
    }
    if (cached.theme == null) {
      const legacy = localStorage.getItem('kb_theme') as Theme | null
      if (legacy) cached.theme = legacy
    }
    if (cached.app_language != null) {
      cached.app_language = normalizeAppLanguage(cached.app_language)
      writeLocal('app_language', cached.app_language)
    }
    const hadLocalTheme = cached.theme != null
    if (Object.keys(cached).length) set(cached as any)
    applyTheme(get().theme, get().accent_color)
    applyAccessibilityPrefs(get())
    document.documentElement.lang = normalizeAppLanguage(get().app_language)

    // 2. Server truth (only when logged in); server wins for server keys.
    try {
      const { getAccessToken } = await import('../services/session')
      if (!getAccessToken()) return
      const res = await settingsApi.get()
      if (res.success) {
        const data = res.data as Partial<UserSettings>
        const serverPatch: Partial<UserSettings> = {}
        for (const k of SERVER_KEYS) {
          // Phase 18: the backend column defaults to 'system', which is
          // indistinguishable from an explicit System choice. With no
          // local preference on this device, keep the dark default
          // instead of flipping a new user to their OS theme; explicit
          // server light/dark always wins, and choosing System in
          // Settings writes both local + server from then on.
          if (k === 'theme' && !hadLocalTheme && data.theme === 'system') continue
          // Phase 49: null is a real server value for the timer
          // (Off) and split visibility (inherit) — skipping it left a
          // stale local timer/visibility claiming server state.
          const nullIsValue =
            k === 'default_disappearing' || k === 'profile_photo_visibility' || k === 'about_visibility'
          if (data[k] !== undefined && (data[k] !== null || nullIsValue)) {
            ;(serverPatch as any)[k] = data[k]
            writeLocal(k, data[k])
          }
        }
        if (Object.keys(serverPatch).length) set(serverPatch as any)
        applyTheme(get().theme, get().accent_color)
      }
    } catch {}
  },

  update: async (patch) => {
    const previous = { ...get() }
    set(patch as any)
    // A manual theme edit wins over Auto mode (auto writes bypass this).
    if (
      !isAutoWriting() &&
      isThemeAutoOn() &&
      ('theme' in patch || 'accent_color' in patch || 'chat_wallpaper' in patch)
    ) {
      setThemeAutoOn(false)
    }
    if (patch.theme) applyTheme(patch.theme, patch.accent_color ?? previous.accent_color)
    else if (patch.accent_color) applyAccent(patch.accent_color)
    if ('reduce_motion' in patch || 'reduce_transparency' in patch || 'larger_text' in patch || 'motion_intensity' in patch || 'high_contrast' in patch) applyAccessibilityPrefs(get())
    // Phase 43: app language drives the document language; removed
    // languages migrate to English.
    if (patch.app_language) {
      patch = { ...patch, app_language: normalizeAppLanguage(patch.app_language) }
      set(patch as any)
      document.documentElement.lang = normalizeAppLanguage(patch.app_language)
    }
    if (patch.desktop_notifications !== undefined) {
      applyDesktopPref(patch.desktop_notifications)
    }
    for (const [k, v] of Object.entries(patch)) {
      writeLocal(k as keyof UserSettings, v)
    }
    // Server persists only keys it knows; local-only keys stay on-device.
    const serverPatch: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(patch)) {
      if (SERVER_KEYS.has(k as keyof UserSettings)) serverPatch[k] = v
    }
    if (Object.keys(serverPatch).length) {
      try {
        const res: any = await settingsApi.update(serverPatch)
        if (res && res.success === false) throw new Error(res.message || 'Settings could not be saved')
      } catch {
        // Honest save: roll the optimistic change back instead of
        // leaving the UI claiming a server setting that never saved.
        const rollback: Record<string, unknown> = {}
        for (const k of Object.keys(serverPatch)) {
          rollback[k] = (previous as any)[k]
          writeLocal(k as keyof UserSettings, (previous as any)[k])
        }
        set(rollback as any)
        if ('theme' in rollback) applyTheme(String(rollback.theme), String(rollback.accent_color ?? previous.accent_color))
        else if ('accent_color' in rollback) applyAccent(String(rollback.accent_color))
        if ('desktop_notifications' in rollback) applyDesktopPref(!!rollback.desktop_notifications)
        try {
          const { useToastStore } = await import('./toast')
          useToastStore.getState().push('Setting could not be saved. Check your connection and try again.', 'error')
        } catch {}
        return false
      }
    }
    return true
  },

  setLocal: (patch) => { set(patch as any); applyAccessibilityPrefs(get()) },

  syncFromServer: (patch) => {
    set(patch as any)
    for (const [k, v] of Object.entries(patch)) writeLocal(k as keyof UserSettings, v)
    if (patch.theme) applyTheme(patch.theme, patch.accent_color ?? get().accent_color)
    else if (patch.accent_color) applyAccent(patch.accent_color)
  },
}))
