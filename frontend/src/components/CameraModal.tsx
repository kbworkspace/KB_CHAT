import { useEffect, useRef, useState } from 'react'
import { X, Camera, RefreshCw } from 'lucide-react'
import { mediaPermissionError, requestMediaStream, stopMediaStream } from '../utils/permissions'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'

/**
 * In-app camera: live preview, front/back switch, capture uploads straight
 * into chat. Tracks are always stopped on close/unmount so the camera
 * light never lingers.
 */
export function CameraModal({
  onClose,
  onCapture,
}: {
  onClose: () => void
  onCapture: (file: File) => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  /* Phase 48: Escape closes only this dialog (unmount stops tracks),
     focus is trapped inside and restored to the opener. */
  useEscapeKey(onClose, true)
  useFocusTrap(dialogRef, true)

  useEffect(() => {
    let stream: MediaStream | null = null
    let live = true
    setError(null)
    setReady(false)
    // Photo capture asks for camera only — never microphone/location.
    requestMediaStream('camera', { facingMode: facing })
      .then((s) => {
        if (!live) {
          stopMediaStream(s)
          return
        }
        stream = s
        if (videoRef.current) {
          videoRef.current.srcObject = s
          videoRef.current.play().catch(() => {})
          setReady(true)
        }
      })
      .catch((err) => {
        if (live) setError(mediaPermissionError(err, 'camera').message)
      })
    return () => {
      live = false
      stopMediaStream(stream)
    }
  }, [facing, attempt])

  const snap = () => {
    const video = videoRef.current
    if (!video || !ready) return
    const w = video.videoWidth || 1280
    const h = video.videoHeight || 720
    if (!w || !h) return
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')
    if (!ctx) return
    // Mirror the front camera so text/selfies look right.
    if (facing === 'user') {
      ctx.translate(w, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(video, 0, 0, w, h)
    c.toBlob(
      (blob) => {
        if (!blob) return
        onCapture(new File([blob], 'camera.jpg', { type: 'image/jpeg' }))
      },
      'image/jpeg',
      0.9,
    )
  }

  return (
    <div
      className="fixed inset-0 z-[90] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Take a photo"
        className="relative bg-card rounded-2xl overflow-hidden shadow-2xl max-w-sm w-full"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-3 border-b flex items-center justify-between">
          <span>
            <span className="block text-sm font-medium">Take a photo</span>
            <span className="block text-[11px] text-muted-foreground">Camera only · microphone and location are not used</span>
          </span>
          <button onClick={onClose} className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-muted" aria-label="Close camera">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="relative bg-black aspect-[3/4] max-h-[60vh] flex items-center justify-center overflow-hidden">
          {error ? (
            <div className="px-6 text-center" role="alert">
              <p className="text-sm text-destructive">{error}</p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="mt-4 min-h-[44px] px-5 rounded-full bg-white text-black text-sm font-semibold"
              >
                Try again
              </button>
            </div>
          ) : (
            <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
          )}
        </div>
        <div className="p-3 flex items-center justify-center gap-4 border-t bg-card">
          <button
            onClick={() => setFacing((f) => (f === 'user' ? 'environment' : 'user'))}
            className="min-w-[44px] min-h-[44px] p-3 flex items-center justify-center rounded-full bg-muted hover:bg-accent transition"
            aria-label="Switch camera"
            title="Switch camera"
          >
            <RefreshCw className="w-5 h-5" />
          </button>
          <button
            onClick={snap}
            disabled={!ready}
            className="w-16 h-16 rounded-full btn-gradient flex items-center justify-center disabled:opacity-40 active:scale-95 transition"
            aria-label="Capture photo"
          >
            <Camera className="w-6 h-6" />
          </button>
          <span className="w-12 text-[11px] text-muted-foreground text-center">
            {facing === 'user' ? 'Front' : 'Back'}
          </span>
        </div>
      </div>
    </div>
  )
}
