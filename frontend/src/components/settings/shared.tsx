import { useEffect, useId, useRef, useState } from 'react'
import { Moon, Sun, Monitor, Wallpaper, Upload, Trash2, Lock, Unlock, Sparkles, Shuffle, Check } from 'lucide-react'
import { useSettingsStore, type UserSettings } from '../../store/settings'
import { useToastStore } from '../../store/toast'
import { useThemeStore, THEME_PRESETS } from '../../store/theme'
import { useLockStore, PIN_RE } from '../../store/lock'
import { ConfirmDialog } from '../ConfirmDialog'
import {
  WALLPAPERS,
  THEME_PACKS,
  CUSTOM_WALLPAPER_KEY,
  customWallpaperUrl,
  imageFileToWallpaper,
  isSlideshowOn,
  setSlideshowOn,
  isThemeAutoOn,
  setThemeAutoOn,
  applyAutoPackNow,
  surprisePack,
} from '../../utils/wallpapers'

/**
 * Shared settings sections — the SINGLE UI source of truth.
 * Both SettingsPanel (desktop sidebar) and SettingsPage (mobile/full page)
 * compose these; nothing here is duplicated anywhere else. Every control
 * calls settings.update(), whose side-effects (theme/accent/push/local
 * cache/server sync) live in the store.
 */

export function SectionLabel({ children }: { children: React.ReactNode }) {
  // Phase 50: readable section titles inside expanded rows — accent
  // bar + 13px semibold, not 11px grey caps.
  return (
    <h2 className="flex items-center gap-2 text-[13px] font-bold tracking-[0.01em] text-foreground pt-2">
      <span aria-hidden="true" className="inline-block w-1 h-4 rounded-full shrink-0" style={{ background: 'linear-gradient(180deg,#7c5cfc,#45b8d4)' }} />
      {children}
    </h2>
  )
}

export function ToggleRow({
  k,
  label,
  desc,
}: {
  k: keyof UserSettings
  label: string
  desc: string
}) {
  const value = useSettingsStore((s) => s[k] as boolean)
  const update = useSettingsStore((s) => s.update)
  return (
    <label className="settings-section flex items-center justify-between cursor-pointer">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="text-xs text-muted-foreground">{desc}</p>
      </div>
      <input
        type="checkbox"
        checked={!!value}
        onChange={(e) => update({ [k]: e.target.checked } as any)}
        className="settings-toggle"
      />
    </label>
  )
}

export function SelectRow({
  k,
  label,
  desc,
  options,
}: {
  k: keyof UserSettings
  label: string
  desc?: string
  options: { id: string; label: string }[]
}) {
  const value = useSettingsStore((s) => s[k] as string)
  const update = useSettingsStore((s) => s.update)
  const selectId = useId()
  return (
    <div className="settings-section">
      <label htmlFor={selectId} className="text-sm font-medium">{label}</label>
      {desc && <p className="text-xs text-muted-foreground mb-1.5">{desc}</p>}
      <select
        id={selectId}
        value={value}
        onChange={(e) => update({ [k]: e.target.value } as any)}
        className="mt-1 w-full min-h-[44px] px-3 py-2 rounded-lg border-[var(--k-border)] bg-background text-base outline-none focus:ring-2 focus:ring-ring"
        aria-label={label}
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  )
}

const THEMES = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
] as const

export const ACCENTS = [
  { id: 'violet', label: 'Violet', color: 'bg-violet-600' },
  { id: 'blue', label: 'Blue', color: 'bg-blue-600' },
  { id: 'emerald', label: 'Emerald', color: 'bg-emerald-600' },
  { id: 'rose', label: 'Rose', color: 'bg-rose-600' },
  { id: 'amber', label: 'Amber', color: 'bg-amber-600' },
  { id: 'indigo', label: 'Indigo', color: 'bg-indigo-600' },
  { id: 'crimson', label: 'Crimson', color: 'bg-red-700' },
  { id: 'cyan', label: 'Cyan', color: 'bg-cyan-600' },
  { id: 'fuchsia', label: 'Fuchsia', color: 'bg-fuchsia-700' },
  { id: 'gold', label: 'Gold', color: 'bg-yellow-600' },
] as const

const VISIBILITY_OPTS = [
  { id: 'everyone', label: 'Everyone' },
  { id: 'contacts', label: 'Contacts only' },
  { id: 'nobody', label: 'Nobody' },
]

export function ThemePicker() {
  const theme = useSettingsStore((s) => s.theme)
  const update = useSettingsStore((s) => s.update)
  return (
    <div>
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="App theme">
      {THEMES.map((opt) => (
        <button
          key={opt.id}
          onClick={() => update({ theme: opt.id as any })} aria-pressed={theme === opt.id}
          className={`settings-theme-btn p-3 min-h-[44px] rounded-xl border flex flex-col items-center gap-1.5 transition-all ${
            theme === opt.id
              ? 'settings-theme-btn-active'
              : 'bg-muted hover:bg-accent border-transparent hover:border-[var(--k-border)]'
          }`}
        >
          <opt.icon className="w-5 h-5" />
          <span className="text-xs font-medium">{opt.label}</span>
        </button>
      ))}
    </div>
    <p className="mt-1.5 text-xs text-muted-foreground" aria-live="polite">
      {theme === 'system'
        ? 'System follows your device appearance and updates live when it changes.'
        : theme === 'light'
          ? 'Light theme across chats, panels and settings. Status viewer and calls stay dark over media.'
          : 'Dark is the default Kronizen look.'}
    </p>
    </div>
  )
}

export function AccentPicker() {
  const accent = useSettingsStore((s) => s.accent_color)
  const update = useSettingsStore((s) => s.update)
  const selected = ACCENTS.find((a) => a.id === accent)
  return (
    <div>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Accent colour">
        {ACCENTS.map((a) => (
          <button
            key={a.id}
            onClick={() => update({ accent_color: a.id })}
            className={`settings-accent-dot ${accent === a.id ? 'active' : ''}`}
            title={`${a.label} accent`}
            aria-label={`${a.label} accent colour`}
            aria-pressed={accent === a.id}
          >
            <span className={`settings-accent-swatch ${a.color}`} aria-hidden="true">
              {accent === a.id && <Check className="settings-accent-check" strokeWidth={3} />}
            </span>
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted-foreground" aria-live="polite">
        Selected: <span className="font-semibold text-foreground">{selected?.label ?? accent}</span>
      </p>
    </div>
  )
}

export function WallpaperPicker() {
  const wallpaper = useSettingsStore((s) => s.chat_wallpaper)
  const update = useSettingsStore((s) => s.update)
  const fileRef = useRef<HTMLInputElement>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [, bump] = useState(0)
  const [slideshow, setSlideshow] = useState(isSlideshowOn)
  const customUrl = customWallpaperUrl()
  const hasCustom = customUrl !== null

  const handleFile = async (f: File | undefined) => {
    if (!f) return
    setMsg(null)
    try {
      const dataUrl = await imageFileToWallpaper(f)
      localStorage.setItem(CUSTOM_WALLPAPER_KEY, dataUrl)
      update({ chat_wallpaper: 'custom' })
      bump((n) => n + 1)
    } catch (e: any) {
      setMsg(e?.message || 'Could not use image')
    }
    if (fileRef.current) fileRef.current.value = ''
  }

  const removeCustom = () => {
    try {
      localStorage.removeItem(CUSTOM_WALLPAPER_KEY)
    } catch {}
    if (wallpaper === 'custom') update({ chat_wallpaper: 'default' })
    bump((n) => n + 1)
  }

  return (
    <div>
      <div className="grid grid-cols-3 gap-2">
        {WALLPAPERS.map((w) => (
          <button
            key={w.id}
            onClick={() => update({ chat_wallpaper: w.id })} aria-pressed={wallpaper === w.id}
            className={`settings-wallpaper-btn h-16 p-2 ${w.className ?? ''} ${wallpaper === w.id ? 'active' : ''}`}
            style={w.css}
          >
            <span className="text-xs bg-card/80 px-1.5 py-0.5 rounded">{w.label}</span>
          </button>
        ))}
        <button
          onClick={() => fileRef.current?.click()}
          className={`settings-wallpaper-btn h-16 p-2 overflow-hidden ${wallpaper === 'custom' ? 'active' : ''}`}
          style={
            hasCustom && customUrl
              ? { backgroundImage: `url(${customUrl})`, backgroundSize: 'cover', backgroundPosition: 'center' }
              : undefined
          }
          title="Upload a custom wallpaper" aria-pressed={wallpaper === 'custom'}
        >
          <span className="text-xs bg-card/80 px-1.5 py-0.5 rounded flex items-center gap-1">
            <Upload className="w-3 h-3" /> Custom
          </span>
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />
      <div className="flex items-center gap-2 mt-1.5">
        {hasCustom && (
          <button
            onClick={removeCustom}
            className="text-[11px] text-muted-foreground hover:text-destructive flex items-center gap-1"
          >
            <Trash2 className="w-3 h-3" /> Remove custom
          </button>
        )}
        {msg && <span className="text-[11px] text-destructive">{msg}</span>}
      </div>
      <label className="flex items-center justify-between gap-2 mt-2 cursor-pointer">
        <span className="text-xs font-medium">
          Slideshow <span className="text-muted-foreground font-normal">· rotate every 45s</span>
        </span>
        <input
          type="checkbox"
          checked={slideshow}
          onChange={(e) => {
            // Slideshow and Auto theme both drive the wallpaper — enabling
            // one stands the other down so they never fight.
            if (e.target.checked) setThemeAutoOn(false)
            setSlideshowOn(e.target.checked)
            setSlideshow(e.target.checked)
          }}
          className="settings-toggle"
          aria-label="Wallpaper slideshow"
        />
      </label>
    </div>
  )
}

export function NotificationPermissionRow() {
  const [, bump] = useState(0)
  const permission =
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  const guidance =
    permission === 'granted'
      ? 'Notifications are allowed for Kronizen.'
      : permission === 'denied'
        ? 'Blocked in browser/app settings. Allow notifications for Kronizen there, then return here.'
        : permission === 'unsupported'
          ? 'Notifications are not supported in this browser.'
          : 'Kronizen asks only when you tap this row or turn on Desktop notifications.'
  return (
    <button
      type="button"
      disabled={permission !== 'default'}
      onClick={() => {
        if ('Notification' in window && Notification.permission === 'default') {
          Notification.requestPermission().then(() => bump((n) => n + 1))
        }
      }}
      className="settings-section w-full min-h-[44px] text-left hover:border-[rgba(var(--accent-rgb),0.35)] transition-colors disabled:cursor-default"
      aria-label={permission === 'default' ? 'Allow notification permission' : `Notification permission ${permission}`}
    >
      <p className="text-sm font-medium">
        {permission === 'default' ? 'Allow notifications' : `Notifications: ${permission}`}
      </p>
      <p className="text-xs text-muted-foreground">{guidance}</p>
    </button>
  )
}

export function MagicThemes() {
  const theme = useSettingsStore((s) => s.theme)
  const accent = useSettingsStore((s) => s.accent_color)
  const wallpaper = useSettingsStore((s) => s.chat_wallpaper)
  const update = useSettingsStore((s) => s.update)
  const toast = useToastStore((s) => s.push)
  const [auto, setAuto] = useState(isThemeAutoOn)
  // An auto write re-renders via the store, but the toggle itself lives in
  // localStorage — resync when the store triple changes underneath us.
  useEffect(() => {
    setAuto(isThemeAutoOn())
  }, [theme, accent, wallpaper])

  const onAuto = async (v: boolean) => {
    setThemeAutoOn(v)
    setAuto(v)
    if (v) {
      setSlideshowOn(false)
      const applied = await applyAutoPackNow({ theme, accent_color: accent, chat_wallpaper: wallpaper }, update)
      if (!applied) {
        // The pack save was rolled back — auto must not claim to be on.
        setThemeAutoOn(false)
        setAuto(false)
      }
    }
  }

  const onSurprise = async () => {
    const pick = surprisePack({ theme, accent_color: accent, chat_wallpaper: wallpaper })
    const saved = await update({ theme: pick.theme, accent_color: pick.accent, chat_wallpaper: pick.wallpaper })
    if (saved) toast(`Theme: ${pick.label}`, 'success')
  }

  return (
    <div>
      <p className="text-xs font-medium mb-2 flex items-center gap-1">
        <Sparkles className="w-3 h-3" /> Magic
      </p>
      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="text-xs font-medium">
          Auto theme <span className="text-muted-foreground font-normal">· follows time of day</span>
        </span>
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => onAuto(e.target.checked)}
          className="settings-toggle"
          aria-label="Auto theme follows time of day"
        />
      </label>
      <button
        onClick={onSurprise}
        className="mt-2 w-full py-2 rounded-xl bg-muted hover:bg-muted/80 transition-colors text-xs font-semibold flex items-center justify-center gap-1.5 min-h-[44px]"
      >
        <Shuffle className="w-3.5 h-3.5" aria-hidden="true" /> Surprise me
      </button>
    </div>
  )
}

export function ThemePackPicker() {
  const theme = useSettingsStore((s) => s.theme)
  const accent = useSettingsStore((s) => s.accent_color)
  const wallpaper = useSettingsStore((s) => s.chat_wallpaper)
  const update = useSettingsStore((s) => s.update)
  return (
    <div className="grid grid-cols-2 gap-2">
      {THEME_PACKS.map((p) => {
        const active = theme === p.theme && accent === p.accent && wallpaper === p.wallpaper
        return (
          <button
            key={p.id}
            aria-pressed={active}
            aria-label={`${p.label} theme pack`}
            onClick={() => update({ theme: p.theme, accent_color: p.accent, chat_wallpaper: p.wallpaper })}
            className={`relative h-20 overflow-hidden rounded-xl border text-left transition-all active:scale-[0.98] ${
              active
                ? 'border-primary ring-2 ring-primary/40 shadow-lg shadow-primary/20'
                : 'border-transparent hover:border-[var(--k-border)]'
            }`}
            style={p.preview}
            title={p.desc}
          >
            <span className="absolute inset-x-0 bottom-0 px-2 py-1 text-[11px] font-semibold text-white bg-black/45">
              {p.label}
            </span>
            {active && (
              <span className="absolute top-1.5 right-1.5 text-[11px] px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground font-bold">
                On
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

export function ThemeStorePresets() {
  const { currentThemeId, setTheme } = useThemeStore()
  return (
    <div className="grid grid-cols-2 gap-2">
      {THEME_PRESETS.map((t) => {
        const active = currentThemeId === t.id
        return (
          <button
            key={t.id}
            aria-pressed={active}
            aria-label={`${t.name} theme`}
            onClick={() => setTheme(t.id)}
            className={`relative overflow-hidden rounded-xl border text-left transition-all active:scale-[0.98] ${
              active
                ? 'border-primary ring-2 ring-primary/40 shadow-lg shadow-primary/20'
                : 'border-transparent hover:border-[var(--k-border)]'
            }`}
            style={{ background: t.colors.bgSecondary }}
            title={t.description}
          >
            <div className="p-2.5">
              <div className="flex items-center gap-2">
                <span className="text-base">{t.icon}</span>
                <span className="text-[11px] font-semibold text-white">{t.name}</span>
              </div>
              <div className="flex gap-1 mt-2">
                <span className="w-8 h-4 rounded-md" style={{ background: t.colors.bubbleReceived }} />
                <span className="w-8 h-4 rounded-md ml-auto" style={{ background: t.colors.bubbleSent }} />
              </div>
              <div className="flex gap-1 mt-1.5">
                {[t.colors.accentPrimary, t.colors.accentSecondary, t.colors.accentTertiary].map((c) => (
                  <span key={c} className="w-3 h-3 rounded-full" style={{ background: c }} />
                ))}
              </div>
            </div>
            {active && (
              <span className="absolute top-1.5 right-1.5 text-[11px] px-1.5 py-0.5 rounded-full bg-primary text-primary-foreground font-bold">
                On
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}

const APP_LANGUAGES = [
  { id: 'en', label: 'English', native: "English (device's language)" },
  { id: 'hi', label: 'Hindi', native: 'हिन्दी' },
  { id: 'mr', label: 'Marathi', native: 'मराठी' },
  { id: 'gu', label: 'Gujarati', native: 'ગુજરાતી' },
  { id: 'bn', label: 'Bengali', native: 'বাংলা' },
  { id: 'te', label: 'Telugu', native: 'తెలుగు' },
  { id: 'kn', label: 'Kannada', native: 'ಕನ್ನಡ' },
  { id: 'ml', label: 'Malayalam', native: 'മലയാളം' },
  { id: 'pa', label: 'Punjabi', native: 'ਪੰਜਾਬੀ' },
  { id: 'ur', label: 'Urdu', native: 'اردو' },
]

export function LanguagePicker() {
  const storedLang = useSettingsStore((s) => s.app_language)
  const lang = APP_LANGUAGES.some((l) => l.id === storedLang) ? storedLang : 'en'
  const update = useSettingsStore((s) => s.update)
  return (
    <div>
      {APP_LANGUAGES.map((l) => {
        const selected = lang === l.id
        const available = l.id === 'en'
        return (
          <button
            key={l.id}
            aria-pressed={selected}
            disabled={!available}
            onClick={() => update({ app_language: l.id } as any)}
            className="w-full min-h-[52px] flex items-center gap-4 py-3 text-left disabled:cursor-default"
          >
            <span
              className={`w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${
                selected ? 'border-green-500' : 'border-muted-foreground/40'
              }`}
            >
              {selected && <span className="w-3 h-3 rounded-full bg-green-500" />}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-medium">{l.native}</span>
              <span className="block text-xs text-muted-foreground uppercase tracking-wide">
                {l.label}
                {!available && ' • soon'}
              </span>
            </span>
          </button>
        )
      })}
      <p className="text-xs text-muted-foreground mt-1">
        Kronizen is in English now. Other languages are coming soon.
      </p>
    </div>
  )
}

export function AppearanceSettings() {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Theme, accent and wallpaper save to your account. Spacing and bubble style are saved on this device only. Message font size lives in Chats → Font size.
        Light, Dark and System are all complete; new accounts start in Dark until you choose otherwise.
      </p>
      <MagicThemes />
      <div>
        <p className="text-xs font-medium mb-2">3D theme presets</p>
        <p className="text-xs text-muted-foreground mb-2">Every theme in the theme store — one tap recolors the whole app</p>
        <ThemeStorePresets />
      </div>
      <div>
        <p className="text-xs font-medium mb-2">Theme packs</p>
        <p className="text-xs text-muted-foreground mb-2">One tap sets mode, accent and wallpaper together</p>
        <ThemePackPicker />
      </div>
      <ThemePicker />
      <div>
        <p className="text-xs font-medium mb-2">Accent color</p>
        <AccentPicker />
      </div>
      <div>
        <p className="text-xs font-medium mb-2 flex items-center gap-1">
          <Wallpaper className="w-3 h-3" /> Wallpaper
        </p>
        <WallpaperPicker />
      </div>
      <SelectRow
        k="message_density"
        label="Message spacing"
        desc="Spacing on this device"
        options={[
          { id: 'comfortable', label: 'Comfortable' },
          { id: 'compact', label: 'Compact' },
        ]}
      />
      <SelectRow
        k="bubble_style"
        label="Bubble style"
        desc="Shape of message bubbles"
        options={[
          { id: 'cozy', label: 'Cozy' },
          { id: 'sharp', label: 'Sharp' },
          { id: 'cloud', label: 'Cloud' },
          { id: 'pop', label: 'Pop' },
        ]}
      />
    </div>
  )
}

export function QuietHoursRow() {
  const enabled = useSettingsStore((s) => s.quiet_hours_enabled)
  const start = useSettingsStore((s) => s.quiet_start)
  const end = useSettingsStore((s) => s.quiet_end)
  const update = useSettingsStore((s) => s.update)
  // Always send the device offset with the window so offline push (server)
  // and in-app alerts use the same local times.
  const toast = useToastStore((s) => s.push)
  const save = (patch: Record<string, unknown>) => {
    import('../../utils/quietHours')
      .then((m) => update({ ...patch, quiet_utc_offset: m.deviceUtcOffsetMinutes() } as any))
      .catch(() => toast('Quiet hours could not be saved. Try again.', 'error'))
  }
  return (
    <div className="settings-section">
      <label className="flex items-center justify-between cursor-pointer">
        <div>
          <p className="text-sm font-medium">Quiet hours</p>
          <p className="text-xs text-muted-foreground">
            Silence alerts on a schedule. Calls still ring; Do not disturb silences everything.
          </p>
        </div>
        <input
          type="checkbox"
          checked={!!enabled}
          onChange={(e) => save({ quiet_hours_enabled: e.target.checked })}
          className="settings-toggle"
          aria-label="Quiet hours"
        />
      </label>
      {enabled && (
        <div className="flex items-center gap-2 mt-2">
          <label className="flex-1 text-xs text-muted-foreground">
            From
            <input
              type="time"
              value={start}
              onChange={(e) => e.target.value && save({ quiet_start: e.target.value })}
              className="mt-1 w-full min-h-[44px] px-3 py-2 rounded-lg border-[var(--k-border)] bg-background text-base outline-none focus:ring-2 focus:ring-ring"
              aria-label="Quiet hours start"
            />
          </label>
          <label className="flex-1 text-xs text-muted-foreground">
            Until
            <input
              type="time"
              value={end}
              onChange={(e) => e.target.value && save({ quiet_end: e.target.value })}
              className="mt-1 w-full min-h-[44px] px-3 py-2 rounded-lg border-[var(--k-border)] bg-background text-base outline-none focus:ring-2 focus:ring-ring"
              aria-label="Quiet hours end"
            />
          </label>
        </div>
      )}
    </div>
  )
}

export function NotificationSettings() {
  return (
    <div className="space-y-2">
      <ToggleRow k="is_muted" label="Do not disturb" desc="Silence all alerts, calls included — in app and offline push" />
      <QuietHoursRow />
      <ToggleRow k="message_notifications" label="Message notifications" desc="Master switch for 1-1, group and mention alerts" />
      <SectionLabel>Alert me about</SectionLabel>
      <ToggleRow k="notif_groups" label="Groups" desc="Group messages (mentions below can still alert)" />
      <ToggleRow k="notif_mentions" label="Mentions" desc="When someone @mentions you in a group" />
      <ToggleRow k="notif_channels" label="Channels" desc="New posts in channels you follow" />
      <ToggleRow k="notif_communities" label="Communities" desc="Community announcements" />
      <ToggleRow k="notif_status" label="Status" desc="Status reactions, replies and mentions" />
      <ToggleRow k="notif_calls" label="Calls" desc="Incoming call alerts when you're offline" />
      <SectionLabel>How alerts arrive</SectionLabel>
      <ToggleRow k="sound_enabled" label="Sound" desc="Play a tone on new message" />
      <SelectRow
        k="sound_tone"
        label="Notification tone"
        desc="Tone on this device"
        options={[
          { id: 'blip', label: 'Blip' },
          { id: 'chime', label: 'Chime' },
          { id: 'pop', label: 'Pop' },
          { id: 'marimba', label: 'Marimba' },
        ]}
      />
      <ToggleRow k="vibrate_enabled" label="Vibration" desc="Short buzz on new message (mobile, this device)" />
      <ToggleRow k="desktop_notifications" label="Desktop notifications" desc="Browser popup when chat is in background" />
      <ToggleRow k="notification_previews" label="Show message previews" desc="Include sender + text in popups and offline notifications; off shows just “New message”" />
      <NotificationPermissionRow />
    </div>
  )
}

export function AppLockSettings() {
  const hasPin = useLockStore((s) => s.hasPin)
  const enabled = useLockStore((s) => s.enabled)
  const setupPin = useLockStore((s) => s.setupPin)
  const verifyPin = useLockStore((s) => s.verifyPin)
  const setEnabled = useLockStore((s) => s.setEnabled)
  const clearPin = useLockStore((s) => s.clearPin)
  const lock = useLockStore((s) => s.lock)
  const [settingUp, setSettingUp] = useState(false)
  // Phase 49: changing/disabling/removing an existing PIN first proves
  // the current one — an unlocked phone alone is not enough.
  const [pinMode, setPinMode] = useState<'change' | 'disable' | 'remove'>('change')
  const [currentPin, setCurrentPin] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)

  const save = async () => {
    if (hasPin && !(await verifyPin(currentPin))) {
      setMsg('Current PIN is incorrect')
      return
    }
    if (pinMode === 'disable') {
      setEnabled(false)
      setCurrentPin('')
      setSettingUp(false)
      setMsg('App lock is off on this device')
      return
    }
    if (pinMode === 'remove') {
      clearPin()
      setCurrentPin('')
      setSettingUp(false)
      setMsg('App lock PIN removed from this device')
      return
    }
    if (!PIN_RE.test(pin)) {
      setMsg('PIN must be 4–6 digits')
      return
    }
    setBusy(true)
    try {
      await setupPin(pin)
      setPin('')
      setCurrentPin('')
      setSettingUp(false)
      setMsg('App lock is on')
    } catch (e: any) {
      setMsg(e?.message || 'Could not set PIN')
    } finally {
      setBusy(false)
    }
  }
  const startPinAction = (mode: 'change' | 'disable' | 'remove') => {
    setPinMode(mode)
    setCurrentPin('')
    setPin('')
    setMsg(null)
    setSettingUp(true)
  }

  return (
    <div className="settings-section space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium flex items-center gap-1.5">
            {enabled ? <Lock className="w-3.5 h-3.5 text-primary" /> : <Unlock className="w-3.5 h-3.5" />}
            App lock
          </p>
          <p className="text-xs text-muted-foreground">PIN gate on boot + auto-lock when away 1 min</p>
        </div>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!hasPin}
          onChange={(e) => {
            if (e.target.checked) setEnabled(true)
            else startPinAction('disable')
          }}
          className="settings-toggle"
          aria-label="App lock"
        />
      </div>
      {!hasPin || settingUp ? (
        <div className="space-y-2 pt-1">
          {hasPin && (
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="Current PIN"
              className="auth-input w-full min-h-[44px] px-3 py-2 rounded-lg text-base tracking-[0.3em] text-center" aria-label="Current app lock PIN"
            />
          )}
          {pinMode === 'change' && (
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder={hasPin ? 'New 4–6 digit PIN' : 'Choose a 4–6 digit PIN'}
              className="auth-input w-full min-h-[44px] px-3 py-2 rounded-lg text-base tracking-[0.3em] text-center" aria-label="App lock PIN"
            />
          )}
          <div className="flex gap-2">
            <button
              onClick={save}
              disabled={busy || (hasPin && !PIN_RE.test(currentPin)) || (pinMode === 'change' && !PIN_RE.test(pin))}
              className="auth-submit-btn flex-1 min-h-[44px] py-2 rounded-lg text-white text-sm font-medium disabled:opacity-50"
            >
              {busy
                ? 'Saving…'
                : pinMode === 'disable'
                  ? 'Turn off app lock'
                  : pinMode === 'remove'
                    ? 'Remove PIN'
                    : hasPin
                      ? 'Change PIN'
                      : 'Turn on app lock'}
            </button>
            {hasPin && (
              <button onClick={() => { setSettingUp(false); setPin(''); setCurrentPin(''); setMsg(null) }} className="px-3 min-h-[44px] py-2 rounded-lg bg-background border border-[var(--k-border)] text-sm">
                Cancel
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex gap-2 pt-1">
          <button onClick={() => startPinAction('change')} className="flex-1 min-h-[44px] py-1.5 rounded-lg bg-background border border-[var(--k-border)] text-xs hover:bg-muted transition-colors">
            Change PIN
          </button>
          <button onClick={() => lock()} className="flex-1 min-h-[44px] py-1.5 rounded-lg bg-background border border-[var(--k-border)] text-xs hover:bg-muted transition-colors">
            Lock now
          </button>
          <button
            type="button"
            onClick={() => setConfirmRemove(true)}
            className="flex-1 min-h-[44px] py-1.5 rounded-lg bg-background border border-[var(--k-border)] text-xs text-destructive hover:bg-destructive/10 transition-colors"
          >
            Remove
          </button>
        </div>
      )}
      {msg && <p role="status" aria-live="polite" className="text-xs text-center p-1.5 rounded-lg bg-background">{msg}</p>}
      {confirmRemove && (
        <ConfirmDialog
          title="Remove app lock PIN?"
          body="The PIN will be removed from this device only. Anyone with this device could open Kronizen and locked chats."
          confirmLabel="Remove PIN"
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => { setConfirmRemove(false); startPinAction('remove') }}
        />
      )}
    </div>
  )
}

const TIMER_OPTS = [
  { id: '', label: 'Off' },
  { id: '86400', label: '24 hours' },
  { id: '604800', label: '7 days' },
  { id: '7776000', label: '90 days' },
]

export function DefaultTimerRow() {
  const value = useSettingsStore((s) => s.default_disappearing as number | null)
  const update = useSettingsStore((s) => s.update)
  const timerId = useId()
  return (
    <div className="settings-section">
      <label htmlFor={timerId} className="text-sm font-medium">Default timer</label>
      <p className="text-xs text-muted-foreground mb-1.5">New chats auto-delete messages after this long</p>
      <select
        id={timerId}
        value={value == null ? '' : String(value)}
        onChange={(e) => update({ default_disappearing: e.target.value === '' ? null : Number(e.target.value) } as any)}
        className="mt-1 w-full min-h-[44px] px-3 py-2 rounded-lg border-[var(--k-border)] bg-background text-base outline-none focus:ring-2 focus:ring-ring"
        aria-label="Default disappearing timer"
      >
        {TIMER_OPTS.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  )
}

export function PrivacyQuickSettings() {
  return (
    <div className="space-y-2">
      <SelectRow k="online_status_visible" label="Online status" desc="Who can see when you're online" options={VISIBILITY_OPTS} />
      <ToggleRow k="read_receipts" label="Read receipts" desc="Send blue ticks when you read messages" />
      <SelectRow k="last_seen_visible" label="Last seen" desc="Who can see your last active time" options={VISIBILITY_OPTS} />
      <SelectRow
        k="status_default_audience"
        label="Status default audience"
        desc="Who new statuses go to unless you change it while posting"
        options={[
          { id: 'contacts', label: 'My contacts' },
          { id: 'close_friends', label: 'Close Friends' },
          { id: 'selected', label: 'Selected people' },
          { id: 'nobody', label: 'Only me' },
        ]}
      />
      {/* Default timer lives once, under Disappearing messages (Phase 13.1). */}
    </div>
  )
}

export function ChatSettings() {
  return (
    <div className="space-y-2">
      <ToggleRow k="enter_to_send" label="Enter to send" desc="Enter sends, Shift+Enter adds a new line" />
      <ToggleRow k="media_auto_download" label="Media auto-download" desc="Load images/videos inline; off shows tap-to-load" />
      <ToggleRow k="typing_indicators" label="Typing indicators" desc="Send and show “typing…” states" />
      <ToggleRow k="link_previews" label="Link previews" desc="Unfurl links into rich cards" />
    </div>
  )
}
