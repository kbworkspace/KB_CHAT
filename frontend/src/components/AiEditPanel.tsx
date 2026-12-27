import { useState } from 'react'
import { ArrowLeft, Sparkles, Palette, Lightbulb, Image as ImageIcon, Download, Send, RefreshCw, Loader2 } from 'lucide-react'
import { useEscapeKey } from '../hooks/useDismiss'
import { downloadMedia, downloadFilename } from '../utils/mediaActions'
import { getAccessToken } from '../services/session'

/**
 * Phase 37 — Edit with AI (Kronizen original; layout inspired by the
 * reference Krishna sent, no copied branding). Modes: Describe,
 * Restyle presets, Ideas, Background. The backend generates an honest
 * "AI recreation" from a description of the photo — labelled as such,
 * never claimed as a pixel edit. Before/after compare slider, Send
 * edited / Save / Retry.
 */

export interface AiEditResult {
  mode: string
  image_url?: string
  result?: string
  ideas?: string[]
  seed?: number
  description_used?: boolean
  label?: string
}

const PRESETS = [
  { id: 'cool', label: 'Cool', swatch: 'linear-gradient(135deg,#7dd3fc,#1d4ed8)' },
  { id: 'cartoon', label: 'Cartoon', swatch: 'linear-gradient(135deg,#fbbf24,#ef4444)' },
  { id: 'dreamy', label: 'Dreamy', swatch: 'linear-gradient(135deg,#fbcfe8,#a78bfa)' },
  { id: 'anime', label: 'Anime', swatch: 'linear-gradient(135deg,#f472b6,#38bdf8)' },
  { id: 'watercolor', label: 'Watercolor', swatch: 'linear-gradient(135deg,#a7f3d0,#60a5fa)' },
  { id: 'neon', label: 'Neon', swatch: 'linear-gradient(135deg,#22d3ee,#e879f9)' },
  { id: 'vintage', label: 'Vintage', swatch: 'linear-gradient(135deg,#d6a35c,#8a5a2b)' },
  { id: 'golden', label: 'Golden', swatch: 'linear-gradient(135deg,#f6d365,#d9a94f)' },
]

type Mode = 'describe' | 'restyle' | 'ideas' | 'background'
const MODES: { id: Mode; label: string; icon: typeof Sparkles }[] = [
  { id: 'describe', label: 'Describe', icon: Sparkles },
  { id: 'restyle', label: 'Restyle', icon: Palette },
  { id: 'ideas', label: 'Ideas', icon: Lightbulb },
  { id: 'background', label: 'Background', icon: ImageIcon },
]

function friendlyError(e: any): string {
  const detail = e?.response?.data?.detail || e?.response?.data?.message
  if (typeof detail === 'string' && detail.trim()) return detail
  return 'Edit with AI could not finish right now. Please try again.'
}

export function AiEditPanel({ originalUrl, name, onClose, onEditWithAI, onSendEdited }: {
  originalUrl: string
  name: string
  onClose: () => void
  onEditWithAI: (payload: { mode: string; prompt?: string; preset?: string; seed?: number }) => Promise<AiEditResult>
  onSendEdited?: (file: File) => Promise<void>
}) {
  const [mode, setMode] = useState<Mode>('restyle')
  const [preset, setPreset] = useState('cool')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<AiEditResult | null>(null)
  const [compare, setCompare] = useState(50)
  const [notice, setNotice] = useState<string | null>(null)

  useEscapeKey(onClose, true)

  const run = async (payload: { mode: string; prompt?: string; preset?: string; seed?: number }) => {
    setBusy(true); setError(null); setNotice(null)
    try {
      const res = await onEditWithAI(payload)
      setResult(res)
      setCompare(50)
    } catch (e: any) {
      setError(friendlyError(e))
    } finally { setBusy(false) }
  }
  const generate = () => {
    if (mode === 'describe') void run({ mode, prompt: prompt.trim() || undefined })
    else if (mode === 'ideas') void run({ mode })
    else if (mode === 'background') void run({ mode, prompt: prompt.trim() || undefined })
    else void run({ mode, preset, prompt: prompt.trim() || undefined })
  }
  const retry = () => {
    if (!result) return
    void run({
      mode: result.mode === 'ideas' || result.mode === 'describe' ? 'restyle' : result.mode,
      preset, prompt: prompt.trim() || undefined,
      seed: Math.floor(Math.random() * 999999),
    })
  }
  const sendEdited = async () => {
    if (!result?.image_url || !onSendEdited) return
    setBusy(true); setError(null)
    try {
      const res = await fetch(result.image_url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      const type = blob.type || 'image/jpeg'
      const file = new File([blob], downloadFilename(`ai-edited-${name}`, type), { type })
      await onSendEdited(file)
      onClose()
    } catch {
      setError('Could not send the AI image. Save it first, then attach it in chat.')
    } finally { setBusy(false) }
  }
  const save = async () => {
    if (!result?.image_url) return
    const r = await downloadMedia(result.image_url, `ai-edited-${name}`, 'image/jpeg', getAccessToken())
    setNotice(r === 'gallery' ? 'Saved to gallery' : r === 'shared' ? 'Choose “Save to gallery” in the share sheet' : r === 'saved' ? 'Download started — check your Downloads' : r === 'cancelled' ? 'Save cancelled' : 'Could not save — please try again')
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Edit with AI" className="kz37-aiedit" data-kz35-chrome>
      <div className="kz36-editor-top">
        <button onClick={onClose} className="kz35-icon-btn" aria-label="Back from Edit with AI"><ArrowLeft className="w-6 h-6" /></button>
        <p className="flex-1 font-semibold truncate flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-[#d9a94f]" /> Edit with AI
        </p>
      </div>

      <div className="kz37-aiedit-body">
        {result?.image_url ? (
          <>
            <div className="kz37-compare" aria-label="Before and after comparison">
              <img src={originalUrl} alt="Original" className="kz37-compare-img" draggable={false} />
              <div className="kz37-compare-after" style={{ clipPath: `inset(0 0 0 ${compare}%)` }}>
                <img src={result.image_url} alt="AI recreation" className="kz37-compare-img" draggable={false} />
              </div>
              <span className="kz37-compare-tag left-2">Before</span>
              <span className="kz37-compare-tag right-2">After</span>
              <span className="kz37-compare-line" style={{ left: `${compare}%` }} aria-hidden="true" />
            </div>
            <input
              type="range" min={0} max={100} value={compare}
              onChange={e => setCompare(Number(e.target.value))}
              aria-label="Compare before and after"
              className="kz35-seek w-full"
            />
            <p className="text-xs text-white/70 text-center px-2">
              {result.label || 'AI recreation — generated from a description of your photo.'}
              {result.description_used === false ? ' The original could not be described, so this used your instruction only.' : ''}
            </p>
          </>
        ) : (
          <div className="kz37-aiedit-original">
            <img src={originalUrl} alt={name} draggable={false} />
          </div>
        )}

        {busy && (
          <p className="flex items-center justify-center gap-2 text-white/85 py-2" role="status">
            <Loader2 className="w-5 h-5 animate-spin" /> Kronizen AI is working…
          </p>
        )}
        {error && <p role="alert" className="text-sm text-red-200 text-center px-3 py-1">{error}</p>}
        {notice && <p role="status" className="text-sm text-white/85 text-center px-3 py-1">{notice}</p>}

        {result?.mode === 'describe' && result.result && (
          <p className="kz37-aiedit-text">{result.result}</p>
        )}
        {result?.mode === 'ideas' && result.ideas && (
          <div className="flex flex-col gap-2 px-1" aria-label="AI ideas">
            {result.ideas.map(idea => (
              <button
                key={idea}
                className="kz37-idea"
                disabled={busy}
                onClick={() => { setMode('restyle'); setPrompt(idea); void run({ mode: 'restyle', prompt: idea }) }}
              >
                <Lightbulb className="w-4 h-4 shrink-0 text-[#d9a94f]" /> {idea}
              </button>
            ))}
          </div>
        )}

        {mode === 'restyle' && (
          <div className="kz37-presets" aria-label="Restyle presets">
            {PRESETS.map(p => (
              <button
                key={p.id}
                onClick={() => setPreset(p.id)}
                aria-pressed={preset === p.id}
                className={`kz37-preset ${preset === p.id ? 'kz37-preset-on' : ''}`}
              >
                <span className="kz37-preset-swatch" style={{ background: p.swatch }} aria-hidden="true" />
                {p.label}
              </button>
            ))}
          </div>
        )}

        <input
          value={prompt}
          onChange={e => setPrompt(e.target.value.slice(0, 500))}
          placeholder={
            mode === 'background' ? 'New background… e.g. beach at sunset'
            : mode === 'describe' ? 'Ask about this photo… (optional)'
            : 'Describe your edit… (optional)'
          }
          aria-label="Describe your AI edit"
          className="kz36-editor-text"
          onKeyDown={e => { if (e.key === 'Enter' && !busy) generate() }}
        />

        <div className="kz37-modes" role="tablist" aria-label="Edit with AI modes">
          {MODES.map(m => (
            <button
              key={m.id}
              role="tab"
              aria-selected={mode === m.id}
              onClick={() => setMode(m.id)}
              className={`kz37-mode ${mode === m.id ? 'kz37-mode-on' : ''}`}
            >
              <m.icon className="w-5 h-5" /> {m.label}
            </button>
          ))}
        </div>

        <div className="kz36-editor-actions">
          {result?.image_url ? (
            <>
              <button onClick={retry} disabled={busy} className="kz36-action-btn">
                <RefreshCw className="w-5 h-5" /> Retry
              </button>
              <button onClick={() => void save()} disabled={busy} className="kz36-action-btn">
                <Download className="w-5 h-5" /> Save
              </button>
              {onSendEdited && (
                <button onClick={() => void sendEdited()} disabled={busy} className="kz36-action-btn kz36-action-primary">
                  <Send className="w-5 h-5" /> Send edited
                </button>
              )}
            </>
          ) : (
            <button onClick={generate} disabled={busy} className="kz36-action-btn kz36-action-primary">
              <Sparkles className="w-5 h-5" />
              {mode === 'describe' ? 'Describe photo' : mode === 'ideas' ? 'Get ideas' : 'Generate AI edit'}
            </button>
          )}
        </div>
        {result?.image_url && (
          <button onClick={generate} disabled={busy} className="kz37-again">
            Generate again with current settings
          </button>
        )}
      </div>
    </div>
  )
}
