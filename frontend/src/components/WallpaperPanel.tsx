import { useEffect, useRef } from 'react'
import { ArrowLeft, Check, ImagePlus, RotateCcw, Sparkles, Trash2 } from 'lucide-react'
import { WALLPAPERS, convWallpaperView } from '../utils/wallpapers'
import { ACCENTS } from './settings/shared'
import { getAccentVars } from '../store/settings'

/**
 * Phase 30 — full-page chat wallpaper sheet (replaces the horizontal
 * strip that used to sit over the chat). Selection applies per-chat
 * immediately (existing behaviour/storage), so the preview mock — and
 * the real chat behind — update live. "Global" resets this chat to
 * follow the theme wallpaper. Custom upload + AI generate are the same
 * pipelines as before, just with room to breathe.
 *
 * z-40 on purpose: below ChatPanels/AiArtDialog (z-50) so the AI-art
 * dialog opened from here lands on top of this sheet, while this sheet
 * still covers the chat. Contact/Group info closes its panel before
 * dispatching kb:open-wallpaper, so nothing needs to sit above z-50.
 */
export function WallpaperPanel({
  convId,
  convTitle,
  convWp,
  convAccent,
  globalWallpaperId,
  customUrl,
  message,
  onClose,
  onSelect,
  onSelectAccent,
  onUploadFile,
  onRemoveCustom,
  onAiArt,
}: {
  convId: number
  convTitle?: string
  /** Per-chat override id, 'custom', or null = follow global. */
  convWp: string | null
  convAccent: string | null
  globalWallpaperId?: string | null
  customUrl: string | null
  message?: string | null
  onClose: () => void
  onSelect: (id: string | null) => void
  onSelectAccent: (id: string | null) => void
  onUploadFile: (f: File | undefined) => void
  onRemoveCustom: () => void
  onAiArt: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const preview = convWallpaperView(convId, globalWallpaperId)
  const globalDef = WALLPAPERS.find((w) => w.id === globalWallpaperId)
  const selectedLabel =
    convWp === 'custom'
      ? 'Custom photo'
      : convWp
        ? WALLPAPERS.find((w) => w.id === convWp)?.label || convWp
        : `Global${globalDef ? ` · ${globalDef.label}` : ''}`

  const swatch = (
    key: string,
    label: string,
    sub: string,
    selected: boolean,
    onClick: () => void,
    style?: React.CSSProperties,
    className = '',
    icon?: React.ReactNode,
  ) => (
    <button
      key={key}
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      aria-label={`${label} wallpaper${selected ? ', selected' : ''}`}
      className={`kz30-wall-swatch ${className} ${selected ? 'is-selected' : ''}`}
      style={style}
    >
      {icon}
      <span className="kz30-wall-swatch-label">{label}</span>
      <span className="kz30-wall-swatch-sub">{sub}</span>
      {selected && (
        <span className="kz30-wall-check" aria-hidden="true">
          <Check />
        </span>
      )}
    </button>
  )

  return (
    <div
      className="kz30-wall"
      role="dialog"
      aria-modal="true"
      aria-label="Chat wallpaper"
      style={{ paddingTop: 'var(--safe-top)', paddingBottom: 'var(--safe-bottom)' }}
    >
      <div className="kz30-wall-header">
        <button type="button" className="kz30-wall-back" onClick={onClose} aria-label="Back" title="Back" autoFocus>
          <ArrowLeft aria-hidden="true" />
        </button>
        <div className="kz30-wall-heading">
          <h2>Chat wallpaper</h2>
          <p>{convTitle ? `Only for ${convTitle}` : 'This conversation only'} · {selectedLabel}</p>
        </div>
        {convWp && (
          <button type="button" className="kz30-wall-reset" onClick={() => onSelect(null)}>
            <RotateCcw aria-hidden="true" /> Reset
          </button>
        )}
      </div>

      {/* Live preview mock — fixed above the scrolling grid so every tap
          is judged against real bubbles, not a bare swatch. */}
      <div className="kz30-wall-preview-wrap">
        <div
          className={`kz30-wall-preview ${preview.className}`}
          style={Object.assign({}, preview.style, convAccent ? getAccentVars(convAccent) : null)}
          aria-hidden="true"
        >
          <span className="kz30-wall-bubble is-in">This is how this chat will look</span>
          <span className="kz30-wall-bubble is-out">Love it — keeping this one</span>
          <span className="kz30-wall-bubble is-in is-short">Perfect</span>
        </div>
      </div>

      <div className="kz30-wall-scroll">
        {message && (
          <p className="kz30-wall-error" role="alert">{message}</p>
        )}

        <h3 className="kz30-wall-section">Wallpaper</h3>
        <div className="kz30-wall-grid" role="group" aria-label="Wallpaper choices">
          {swatch(
            'global',
            'Global',
            'Follows theme',
            !convWp,
            () => onSelect(null),
            globalDef?.css,
            globalDef?.className ?? '',
          )}
          {WALLPAPERS.map((w) =>
            swatch(w.id, w.label.replace(/ · live$/, ''), w.id === 'default' ? 'Plain, no pattern' : w.className ? 'Animated' : 'Pattern', convWp === w.id, () => onSelect(w.id), w.css, w.className ?? ''),
          )}
          {swatch(
            'custom',
            'Custom',
            customUrl ? 'Your photo' : 'Upload photo',
            convWp === 'custom',
            () => fileRef.current?.click(),
            customUrl
              ? { backgroundImage: `url(${customUrl})`, backgroundSize: 'cover', backgroundPosition: 'center' }
              : undefined,
            '',
            <ImagePlus className="kz30-wall-swatch-icon" aria-hidden="true" />,
          )}
          {swatch(
            'ai',
            'AI art',
            'Generate one',
            false,
            onAiArt,
            undefined,
            'kz30-wall-swatch--ai',
            <Sparkles className="kz30-wall-swatch-icon" aria-hidden="true" />,
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          aria-label="Upload a custom wallpaper for this chat"
          onChange={(e) => {
            onUploadFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {customUrl && (
          <button type="button" className="kz30-wall-remove" onClick={onRemoveCustom}>
            <Trash2 aria-hidden="true" /> Remove custom photo
          </button>
        )}

        <h3 className="kz30-wall-section">Chat accent</h3>
        <p className="kz30-wall-hint">Bubble colour for this conversation only.</p>
        <div className="kz30-wall-accents" role="group" aria-label="Chat accent choices">
          <button
            type="button"
            onClick={() => onSelectAccent(null)}
            aria-pressed={!convAccent}
            className={`kz30-wall-accent-global ${!convAccent ? 'is-selected' : ''}`}
          >
            Global
            {!convAccent && <Check aria-hidden="true" />}
          </button>
          {ACCENTS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => onSelectAccent(a.id)}
              aria-label={`${a.label} accent${convAccent === a.id ? ', selected' : ''}`}
              aria-pressed={convAccent === a.id}
              title={a.label}
              className={`kz30-wall-accent-dot ${a.color} ${convAccent === a.id ? 'is-selected' : ''}`}
            >
              {convAccent === a.id && <Check aria-hidden="true" />}
            </button>
          ))}
        </div>
        <p className="kz30-wall-foot">Changes apply instantly to this chat. Reset returns it to your global theme wallpaper and accent.</p>
      </div>
    </div>
  )
}
