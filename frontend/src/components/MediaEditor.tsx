import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, RotateCw, Crop, SlidersHorizontal, Pencil, Type, Download, Send, Loader2 } from 'lucide-react'
import { useEscapeKey } from '../hooks/useDismiss'
import { downloadFilename } from '../utils/mediaActions'

/**
 * Phase 36 — basic photo editor inside the viewer (WhatsApp Edit):
 * rotate, center-crop presets, filters, freehand draw, text overlay.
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

export function MediaEditor({ url, name, onClose, onSendEdited }: {
  url: string
  name: string
  onClose: () => void
  onSendEdited?: (file: File) => Promise<void>
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const strokesRef = useRef<{ x: number; y: number }[][]>([])
  const drawingRef = useRef(false)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [rotation, setRotation] = useState(0)
  const [crop, setCrop] = useState<number | null>(null)
  const [filter, setFilter] = useState('none')
  const [tool, setTool] = useState<'none' | 'draw' | 'text'>('none')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)

  useEscapeKey(onClose, true)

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
    ctx.save()
    ctx.filter = filter
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((rotation * Math.PI) / 180)
    ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh)
    ctx.restore()
    // Freehand strokes (stored in canvas-relative 0..1 coords).
    ctx.strokeStyle = '#ffd166'
    ctx.lineWidth = Math.max(3, canvas.width / 180)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const stroke of strokesRef.current) {
      if (stroke.length < 2) continue
      ctx.beginPath()
      ctx.moveTo(stroke[0].x * canvas.width, stroke[0].y * canvas.height)
      for (const p of stroke.slice(1)) ctx.lineTo(p.x * canvas.width, p.y * canvas.height)
      ctx.stroke()
    }
    if (text.trim()) {
      const size = Math.max(28, canvas.width / 14)
      ctx.font = `700 ${size}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.lineWidth = size / 8
      ctx.strokeStyle = 'rgba(0,0,0,0.65)'
      ctx.fillStyle = '#ffffff'
      const y = canvas.height - size
      ctx.strokeText(text.trim(), canvas.width / 2, y)
      ctx.fillText(text.trim(), canvas.width / 2, y)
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

  return (
    <div role="dialog" aria-modal="true" aria-label="Edit photo" className="kz36-editor" data-kz35-chrome>
      <div className="kz36-editor-top">
        <button onClick={onClose} className="kz35-icon-btn" aria-label="Back from editor"><ArrowLeft className="w-6 h-6" /></button>
        <p className="flex-1 font-semibold truncate">Edit photo</p>
        <button onClick={() => setRotation(r => (r + 90) % 360)} className="kz35-icon-btn" aria-label="Rotate 90 degrees"><RotateCw className="w-5 h-5" /></button>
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
            style={{ touchAction: tool === 'draw' ? 'none' : 'auto' }}
            onPointerDown={e => {
              if (tool !== 'draw') return
              drawingRef.current = true
              strokesRef.current.push([point(e)])
              render()
            }}
            onPointerMove={e => {
              if (!drawingRef.current || tool !== 'draw') return
              strokesRef.current[strokesRef.current.length - 1]?.push(point(e))
              render()
            }}
            onPointerUp={() => { drawingRef.current = false }}
            onPointerCancel={() => { drawingRef.current = false }}
          />
        )}
      </div>
      <div className="kz36-editor-tools">
        <div className="kz36-chip-row" aria-label="Crop">
          <Crop className="w-4 h-4 shrink-0" />
          {CROPS.map(c => (
            <button key={c.label} onClick={() => setCrop(c.ratio)} aria-pressed={crop === c.ratio} className={`kz36-chip ${crop === c.ratio ? 'kz36-chip-on' : ''}`}>{c.label}</button>
          ))}
        </div>
        <div className="kz36-chip-row" aria-label="Filter">
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          {FILTERS.map(f => (
            <button key={f.label} onClick={() => setFilter(f.css)} aria-pressed={filter === f.css} className={`kz36-chip ${filter === f.css ? 'kz36-chip-on' : ''}`}>{f.label}</button>
          ))}
        </div>
        <div className="kz36-chip-row">
          <button onClick={() => setTool(t => (t === 'draw' ? 'none' : 'draw'))} aria-pressed={tool === 'draw'} className={`kz36-chip ${tool === 'draw' ? 'kz36-chip-on' : ''}`}><Pencil className="w-4 h-4" /> Draw</button>
          <button onClick={() => setTool(t => (t === 'text' ? 'none' : 'text'))} aria-pressed={tool === 'text'} className={`kz36-chip ${tool === 'text' ? 'kz36-chip-on' : ''}`}><Type className="w-4 h-4" /> Text</button>
          {strokesRef.current.length > 0 && (
            <button onClick={() => { strokesRef.current = []; render() }} className="kz36-chip">Clear drawing</button>
          )}
        </div>
        {tool === 'text' && (
          <input
            value={text}
            onChange={e => setText(e.target.value.slice(0, 80))}
            placeholder="Type on photo…"
            aria-label="Text on photo"
            className="kz36-editor-text"
          />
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
