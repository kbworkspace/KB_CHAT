import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, RotateCw, Crop, SlidersHorizontal, Pencil, Type, Download, Send,
  Loader2, Undo2, Redo2, FlipHorizontal2, Smile,
} from 'lucide-react'
import { useEscapeKey } from '../hooks/useDismiss'
import { downloadFilename } from '../utils/mediaActions'

/**
 * Phase 36/37 — photo editor inside the viewer (WhatsApp Edit):
 * rotate, flip, center-crop presets, filters + brightness/contrast/
 * saturation sliders, freehand draw (colour + brush size), text
 * (size + colour), sticker/emoji add, full undo/redo history.
 * Save downloads the edited JPEG or sends it as a new message.
 * Cross-origin images that taint the canvas surface an honest error.
 */

const CROPS: { label: string; ratio: number | null }[] = [
  { label: 'Original', ratio: null },
  { label: 'Square', ratio: 1 },
  { label: '4:5', ratio: 4 / 5 },
  { label: '16:9', ratio: 16 / 9 },
]
const FILTERS: { label: string; css: string }[] = [
  { label: 'None', css: 'none' },
  { label: 'Vivid', css: 'saturate(1.5) contrast(1.1)' },
  { label: 'Mono', css: 'grayscale(1)' },
  { label: 'Sepia', css: 'sepia(0.7)' },
  { label: 'Warm', css: 'sepia(0.3) saturate(1.3)' },
]
const COLORS = ['#ffd166', '#ffffff', '#111111', '#ef4444', '#22c55e', '#3b82f6', '#e879f9', '#f97316']
const STICKERS = ['❤️', '🔥', '😂', '😍', '🎉', '👏', '🌟', '🕊️', '👑', '✨', '🙏', '💯']

interface Stroke { color: string; size: number; points: { x: number; y: number }[] }
interface StickerItem { emoji: string; x: number; y: number; size: number }
interface EditState {
  rotation: number
  flip: boolean
  crop: number | null
  filter: string
  brightness: number
  contrast: number
  saturation: number
  strokes: Stroke[]
  text: string
  textSize: number
  textColor: string
  stickers: StickerItem[]
}
const INITIAL: EditState = {
  rotation: 0, flip: false, crop: null, filter: 'none',
  brightness: 100, contrast: 100, saturation: 100,
  strokes: [], text: '', textSize: 100, textColor: '#ffffff', stickers: [],
}

export function MediaEditor({ url, name, onClose, onSendEdited }: {
  url: string
  name: string
  onClose: () => void
  onSendEdited?: (file: File) => Promise<void>
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const drawingRef = useRef(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [state, setState] = useState<EditState>(INITIAL)
  const [past, setPast] = useState<EditState[]>([])
  const [future, setFuture] = useState<EditState[]>([])
  const [tool, setTool] = useState<'none' | 'draw' | 'text' | 'sticker' | 'adjust'>('none')
  const [brushColor, setBrushColor] = useState(COLORS[0])
  const [brushSize, setBrushSize] = useState(6)
  const [busy, setBusy] = useState(false)

  useEscapeKey(onClose, true)

  /** Every change goes through history so Undo/Redo cover all tools. */
  const commit = (next: EditState) => {
    setPast(p => [...p.slice(-39), state])
    setFuture([])
    setState(next)
  }
  const patch = (p: Partial<EditState>) => commit({ ...state, ...p })
  const undo = () => {
    setPast(p => {
      if (!p.length) return p
      setFuture(f => [state, ...f])
      setState(p[p.length - 1])
      return p.slice(0, -1)
    })
  }
  const redo = () => {
    setFuture(f => {
      if (!f.length) return f
      setPast(p => [...p, state])
      setState(f[0])
      return f.slice(1)
    })
  }

  useEffect(() => {
    let cancelled = false
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => { if (!cancelled) { imgRef.current = img; setReady(true) } }
    img.onerror = () => { if (!cancelled) setError('Could not load this image for editing.') }
    img.src = url
    return () => { cancelled = true }
  }, [url])

  const render = () => {
    const canvas = canvasRef.current
    const img = imgRef.current
    if (!canvas || !img) return
    const { rotation, flip, crop, filter, brightness, contrast, saturation } = state
    const rotated = rotation % 180 !== 0
    let sw = img.naturalWidth
    let sh = img.naturalHeight
    if (crop) {
      const r = rotated ? 1 / crop : crop
      if (sw / sh > r) sw = Math.round(sh * r)
      else sh = Math.round(sw / r)
    }
    const sx = (img.naturalWidth - sw) / 2
    const sy = (img.naturalHeight - sh) / 2
    canvas.width = rotated ? sh : sw
    canvas.height = rotated ? sw : sh
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const adjust = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%)`
    ctx.save()
    ctx.filter = filter === 'none' ? adjust : `${filter} ${adjust}`
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    if (flip) ctx.scale(-1, 1)
    ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh)
    ctx.restore()
    // Freehand strokes (canvas-relative 0..1 coords, own colour/size).
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const stroke of state.strokes) {
      if (stroke.points.length < 2) continue
      ctx.strokeStyle = stroke.color
      ctx.lineWidth = Math.max(2, (canvas.width / 180) * (stroke.size / 6))
      ctx.beginPath()
      ctx.moveTo(stroke.points[0].x * canvas.width, stroke.points[0].y * canvas.height)
      for (const p of stroke.points.slice(1)) ctx.lineTo(p.x * canvas.width, p.y * canvas.height)
      ctx.stroke()
    }
    for (const st of state.stickers) {
      const size = (canvas.width / 8) * (st.size / 100)
      ctx.font = `${size}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(st.emoji, st.x * canvas.width, st.y * canvas.height)
    }
    if (state.text.trim()) {
      const size = Math.max(20, (canvas.width / 14) * (state.textSize / 100))
      ctx.font = `700 ${size}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'alphabetic'
      ctx.lineWidth = size / 8
      ctx.strokeStyle = 'rgba(0,0,0,0.65)'
      ctx.fillStyle = state.textColor
      const y = canvas.height - size
      ctx.strokeText(state.text.trim(), canvas.width / 2, y)
      ctx.fillText(state.text.trim(), canvas.width / 2, y)
    }
  }

  useEffect(() => { if (ready) render() })
  // eslint-disable-next-line react-hooks/exhaustive-deps

  const toBlob = (): Promise<Blob> => new Promise((resolve, reject) => {
    const canvas = canvasRef.current
    if (!canvas) return reject(new Error('Editor not ready'))
    try {
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not create edited image'))), 'image/jpeg', 0.92)
    } catch {
      reject(new Error('This image cannot be edited here (cross-origin). Download it and edit on your phone.'))
    }
  })

  const saveDownload = async () => {
    setBusy(true)
    try {
      const blob = await toBlob()
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = downloadFilename(`edited-${name}`, 'image/jpeg')
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 4000)
    } catch (e: any) {
      setError(e?.message || 'Edit failed')
    } finally { setBusy(false) }
  }

  const sendEdited = async () => {
    if (!onSendEdited) return
    setBusy(true)
    try {
      const blob = await toBlob()
      const file = new File([blob], downloadFilename(`edited-${name}`, 'image/jpeg'), { type: 'image/jpeg' })
      await onSendEdited(file)
      onClose()
    } catch (e: any) {
      setError(e?.message || 'Could not send edited image')
    } finally { setBusy(false) }
  }

  const point = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    return { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }
  }
  const colorRow = (value: string, onPick: (c: string) => void, label: string) => (
    <div className="kz36-chip-row" aria-label={label}>
      {COLORS.map(c => (
        <button
          key={c}
          onClick={() => onPick(c)}
          aria-label={`${label} ${c}`}
          aria-pressed={value === c}
          className={`kz37-swatch ${value === c ? 'kz37-swatch-on' : ''}`}
          style={{ background: c }}
        />
      ))}
    </div>
  )
  const slider = (label: string, value: number, min: number, max: number, onChange: (v: number) => void) => (
    <div className="kz37-slider-row">
      <label htmlFor={`kz37-${label}`}>{label}</label>
      <input
        id={`kz37-${label}`}
        type="range" min={min} max={max} value={value}
        aria-label={label}
        onChange={e => onChange(Number(e.target.value))}
      />
      <span className="tabular-nums w-10 text-right">{value}</span>
    </div>
  )

  return (
    <div role="dialog" aria-modal="true" aria-label="Edit photo" className="kz36-editor" data-kz35-chrome>
      <div className="kz36-editor-top">
        <button onClick={onClose} className="kz35-icon-btn" aria-label="Back from editor"><ArrowLeft className="w-6 h-6" /></button>
        <p className="flex-1 font-semibold truncate">Edit photo</p>
        <button onClick={undo} disabled={!past.length} className="kz35-icon-btn disabled:opacity-40" aria-label="Undo"><Undo2 className="w-5 h-5" /></button>
        <button onClick={redo} disabled={!future.length} className="kz35-icon-btn disabled:opacity-40" aria-label="Redo"><Redo2 className="w-5 h-5" /></button>
        <button onClick={() => patch({ flip: !state.flip })} className="kz35-icon-btn" aria-label="Flip horizontal" aria-pressed={state.flip}><FlipHorizontal2 className="w-5 h-5" /></button>
        <button onClick={() => patch({ rotation: (state.rotation + 90) % 360 })} className="kz35-icon-btn" aria-label="Rotate 90 degrees"><RotateCw className="w-5 h-5" /></button>
      </div>
      <div className="kz36-editor-stage">
        {error ? (
          <p className="text-white/85 text-sm px-6 text-center">{error}</p>
        ) : !ready ? (
          <Loader2 className="w-8 h-8 animate-spin text-white/70" aria-label="Loading editor" />
        ) : (
          <canvas
            ref={canvasRef}
            className="kz36-editor-canvas"
            style={{ touchAction: tool === 'draw' || tool === 'sticker' ? 'none' : 'auto' }}
            onPointerDown={e => {
              const p = point(e)
              if (tool === 'draw') {
                drawingRef.current = true
                // Live stroke without history spam; committed on pointer-up.
                setState(s => ({ ...s, strokes: [...s.strokes, { color: brushColor, size: brushSize, points: [p] }] }))
              } else if (tool === 'sticker' && state.stickers.length) {
                const stickers = state.stickers.map((st, i) =>
                  i === state.stickers.length - 1 ? { ...st, x: p.x, y: p.y } : st)
                patch({ stickers })
              }
            }}
            onPointerMove={e => {
              if (!drawingRef.current || tool !== 'draw') return
              const p = point(e)
              setState(s => ({
                ...s,
                strokes: s.strokes.map((st, i) =>
                  i === s.strokes.length - 1 ? { ...st, points: [...st.points, p] } : st),
              }))
            }}
            onPointerUp={() => {
              if (!drawingRef.current) return
              drawingRef.current = false
              // One history entry per stroke.
              setPast(p => [...p.slice(-39), { ...state, strokes: state.strokes.slice(0, -1) }])
              setFuture([])
            }}
            onPointerCancel={() => { drawingRef.current = false }}
          />
        )}
      </div>
      <div className="kz36-editor-tools">
        <div className="kz36-chip-row" aria-label="Crop">
          <Crop className="w-4 h-4 shrink-0" />
          {CROPS.map(c => (
            <button key={c.label} onClick={() => patch({ crop: c.ratio })} aria-pressed={state.crop === c.ratio} className={`kz36-chip ${state.crop === c.ratio ? 'kz36-chip-on' : ''}`}>{c.label}</button>
          ))}
        </div>
        <div className="kz36-chip-row" aria-label="Filter">
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          {FILTERS.map(f => (
            <button key={f.label} onClick={() => patch({ filter: f.css })} aria-pressed={state.filter === f.css} className={`kz36-chip ${state.filter === f.css ? 'kz36-chip-on' : ''}`}>{f.label}</button>
          ))}
        </div>
        <div className="kz36-chip-row">
          <button onClick={() => setTool(t => (t === 'draw' ? 'none' : 'draw'))} aria-pressed={tool === 'draw'} className={`kz36-chip ${tool === 'draw' ? 'kz36-chip-on' : ''}`}><Pencil className="w-4 h-4" /> Draw</button>
          <button onClick={() => setTool(t => (t === 'text' ? 'none' : 'text'))} aria-pressed={tool === 'text'} className={`kz36-chip ${tool === 'text' ? 'kz36-chip-on' : ''}`}><Type className="w-4 h-4" /> Text</button>
          <button onClick={() => setTool(t => (t === 'sticker' ? 'none' : 'sticker'))} aria-pressed={tool === 'sticker'} className={`kz36-chip ${tool === 'sticker' ? 'kz36-chip-on' : ''}`}><Smile className="w-4 h-4" /> Sticker</button>
          <button onClick={() => setTool(t => (t === 'adjust' ? 'none' : 'adjust'))} aria-pressed={tool === 'adjust'} className={`kz36-chip ${tool === 'adjust' ? 'kz36-chip-on' : ''}`}><SlidersHorizontal className="w-4 h-4" /> Adjust</button>
          {(state.strokes.length > 0 || state.stickers.length > 0) && (
            <button onClick={() => patch({ strokes: [], stickers: [] })} className="kz36-chip">Clear drawing</button>
          )}
        </div>
        {tool === 'draw' && (
          <>
            {colorRow(brushColor, setBrushColor, 'Brush colour')}
            {slider('Brush size', brushSize, 2, 24, setBrushSize)}
          </>
        )}
        {tool === 'text' && (
          <>
            <input
              value={state.text}
              onChange={e => setState(s => ({ ...s, text: e.target.value.slice(0, 80) }))}
              onBlur={() => setPast(p => [...p.slice(-39), { ...state, text: '' }])}
              placeholder="Type on photo…"
              aria-label="Text on photo"
              className="kz36-editor-text"
            />
            {colorRow(state.textColor, c => patch({ textColor: c }), 'Text colour')}
            {slider('Text size', state.textSize, 50, 200, v => setState(s => ({ ...s, textSize: v })))}
          </>
        )}
        {tool === 'sticker' && (
          <>
            <div className="kz36-chip-row" aria-label="Add sticker">
              {STICKERS.map(emoji => (
                <button
                  key={emoji}
                  aria-label={`Add sticker ${emoji}`}
                  className="kz37-sticker-btn"
                  onClick={() => patch({ stickers: [...state.stickers, { emoji, x: 0.5, y: 0.5, size: 100 }] })}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <p className="text-xs text-white/65">Tap the photo to place the last sticker.</p>
          </>
        )}
        {tool === 'adjust' && (
          <>
            {slider('Brightness', state.brightness, 40, 180, v => setState(s => ({ ...s, brightness: v })))}
            {slider('Contrast', state.contrast, 40, 180, v => setState(s => ({ ...s, contrast: v })))}
            {slider('Saturation', state.saturation, 0, 220, v => setState(s => ({ ...s, saturation: v })))}
          </>
        )}
        <div className="kz36-editor-actions">
          <button onClick={() => void saveDownload()} disabled={!ready || busy} className="kz36-action-btn">
            <Download className="w-5 h-5" /> Save edited
          </button>
          {onSendEdited && (
            <button onClick={() => void sendEdited()} disabled={!ready || busy} className="kz36-action-btn kz36-action-primary">
              <Send className="w-5 h-5" /> Send edited
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
