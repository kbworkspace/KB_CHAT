import { useEffect, useRef, useState } from 'react'
import { X, Send, Share2 } from 'lucide-react'
import { shareFile } from '../utils/share'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'

/**
 * Meme maker: classic top/bottom-caption meme baked onto a photo via canvas,
 * then handed back as a JPEG File for upload + send. Pure client-side.
 */
export function MemeMaker({
  file,
  onClose,
  onSend,
}: {
  file: File
  onClose: () => void
  onSend: (file: File) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [top, setTop] = useState('')
  const [bottom, setBottom] = useState('')
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  /* Phase 48: Escape closes only this dialog, focus is trapped inside. */
  useEscapeKey(onClose, true)
  useFocusTrap(dialogRef, true)

  useEffect(() => {
    const url = URL.createObjectURL(file)
    const el = new Image()
    el.onload = () => setImg(el)
    el.onerror = () => setError('Could not read that image')
    el.src = url
    return () => {
      URL.revokeObjectURL(url)
      setImg(null)
    }
  }, [file])

  // Redraw live on every keystroke.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !img) return
    const MAX = 1080
    const scale = Math.min(1, MAX / Math.max(img.naturalWidth, img.naturalHeight))
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const size = Math.max(24, Math.round(canvas.width / 10))
    ctx.font = `bold ${size}px Impact, 'Arial Black', sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    ctx.lineWidth = Math.max(3, Math.round(size / 10))
    ctx.strokeStyle = 'black'
    ctx.fillStyle = 'white'
    const drawLine = (text: string, y: number) => {
      const t = text.toUpperCase()
      if (!t) return
      ctx.strokeText(t, canvas.width / 2, y)
      ctx.fillText(t, canvas.width / 2, y)
    }
    drawLine(top, Math.round(canvas.height * 0.04))
    if (bottom) {
      ctx.textBaseline = 'bottom'
      drawLine(bottom, Math.round(canvas.height * 0.96))
    }
  }, [img, top, bottom])

  const bakeMeme = (): Promise<File | null> =>
    new Promise((resolve) => {
      const canvas = canvasRef.current
      if (!canvas || !img) {
        resolve(null)
        return
      }
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            setError('Could not bake meme')
            resolve(null)
            return
          }
          resolve(new File([blob], 'kronizen-meme.jpg', { type: 'image/jpeg' }))
        },
        'image/jpeg',
        0.9,
      )
    })

  const handleSend = async () => {
    if (sending) return
    setSending(true)
    try {
      const file = await bakeMeme()
      if (file) onSend(file)
    } finally {
      setSending(false)
    }
  }

  const handleShareOut = async () => {
    if (sharing || sending) return
    setSharing(true)
    try {
      const file = await bakeMeme()
      if (!file) return
      const r = await shareFile(file, 'Kronizen meme', 'Made with Kronizen Chat 😂')
      setMsg(
        r === 'shared'
          ? 'Shared!'
          : r === 'downloaded'
            ? 'Saved — share it anywhere!'
            : 'Sharing not supported here',
      )
    } finally {
      setSharing(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Meme maker"
        className="relative bg-card rounded-2xl overflow-hidden shadow-2xl max-w-sm w-full max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-3 border-b flex items-center justify-between shrink-0">
          <span className="text-sm font-medium">😂 Meme maker</span>
          <button onClick={onClose} className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-muted shrink-0" aria-label="Close meme maker">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-3 flex items-center justify-center bg-muted/30 min-h-[200px] overflow-y-auto">
          {error ? (
            <p className="text-xs text-destructive">{error}</p>
          ) : (
            <canvas ref={canvasRef} className="max-h-[46vh] w-auto max-w-full rounded-xl shadow" />
          )}
        </div>
        <div className="p-3 space-y-2 border-t bg-card shrink-0">
          <input
            value={top}
            onChange={(e) => setTop(e.target.value)}
            placeholder="TOP TEXT"
            maxLength={60}
            className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-muted border border-transparent focus:bg-background focus:border-primary outline-none text-sm font-bold tracking-wide"
          />
          <input
            value={bottom}
            onChange={(e) => setBottom(e.target.value)}
            placeholder="bottom text"
            maxLength={60}
            className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-muted border border-transparent focus:bg-background focus:border-primary outline-none text-sm font-bold tracking-wide"
          />
          {msg && <p className="text-xs text-center text-primary">{msg}</p>}
          <div className="flex gap-2">
            <button
              onClick={handleSend}
              disabled={!img || sending || sharing}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl btn-gradient font-medium flex items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.98] transition"
            >
              <Send className="w-4 h-4" /> {sending ? 'Baking…' : 'Send meme'}
            </button>
            <button
              onClick={handleShareOut}
              disabled={!img || sending || sharing}
              className="flex-1 min-h-[44px] py-2.5 rounded-xl bg-muted hover:bg-accent font-medium flex items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.98] transition"
              title="Share to other apps"
            >
              <Share2 className="w-4 h-4" /> {sharing ? 'Sharing…' : 'Share'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
