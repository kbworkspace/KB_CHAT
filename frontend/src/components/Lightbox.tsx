import { useState, useEffect, useRef } from 'react'
import { X, ZoomIn, ZoomOut, Download, ChevronLeft, ChevronRight, Share2, Loader2, ImageOff } from 'lucide-react'
import { clampPan, pageSwipeDecision } from '../utils/motion'

export function Lightbox({ images, startIndex, onClose }: {
  images: { url:string, name:string, type?:string, caption?:string, sender?:string, time?:string, noDownload?:boolean }[],
  startIndex: number,
  onClose: ()=>void
}) {
  const [idx, setIdx] = useState(startIndex)
  const [zoom, setZoom] = useState(1)
  const [mediaState, setMediaState] = useState<'loading'|'ready'|'error'>('loading')
  const [retryNonce, setRetryNonce] = useState(0)
  // Phase 15 pan + focal zoom: drag pans while zoomed, double-tap zooms
  // toward the tapped point, pinch zooms around the midpoint.
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [origin, setOrigin] = useState('50% 50%')
  const panStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)
  const cur = images[idx]
  const isVideo = cur ? /\.(mp4|webm|mov|avi|mkv)$/i.test(cur.name) || cur.type?.startsWith('video') : false
  const isPdf = cur ? !isVideo && (/\.pdf$/i.test(cur.name) || (cur.type || '').includes('pdf')) : false

  // Reset zoom when navigating; lock body scroll while the viewer is open.
  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); setOrigin('50% 50%'); setMediaState('loading') }, [idx])
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  // Handle browser back button: push state and close on pop
  useEffect(()=>{
    const state = { viewer: true, idx: startIndex }
    history.pushState(state, '', `#viewer-${startIndex}`)
    const onPop = (e:PopStateEvent)=>{
      onClose()
    }
    window.addEventListener('popstate', onPop)
    return ()=>{
      window.removeEventListener('popstate', onPop)
      // if still open, go back to remove our push
      if (history.state?.viewer) history.back()
    }
  }, [])

  useEffect(()=>{
    const onKey=(e:KeyboardEvent)=>{
      if (e.key==='Escape') {
        // will trigger popstate via history.back() if we pushed
        if (history.state?.viewer) history.back()
        else onClose()
      }
      if (e.key==='ArrowLeft') setIdx(i=> (i-1+images.length)%images.length)
      if (e.key==='ArrowRight') setIdx(i=> (i+1)%images.length)
    }
    window.addEventListener('keydown', onKey)
    return ()=> window.removeEventListener('keydown', onKey)
  }, [images.length, onClose])

  // pinch zoom for mobile
  const lastDistRef = useRef<number|null>(null)
  const swipeStartRef = useRef<{ x: number; y: number; t: number } | null>(null)
  const lastTapRef = useRef(0)
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 1) {
      swipeStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: performance.now() }
      if (zoom > 1) panStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, panX: pan.x, panY: pan.y }
    } else {
      swipeStartRef.current = null
      panStartRef.current = null
    }
  }
  const handleTouchMove = (e:React.TouchEvent)=>{
    if (e.touches.length===2 && !isVideo) {
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY)
      // Focal point: pinch midpoint as transform origin.
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2
      setOrigin(`${(midX / window.innerWidth) * 100}% ${(midY / window.innerHeight) * 100}%`)
      if (lastDistRef.current !== null) {
        const delta = dist - lastDistRef.current
        if (Math.abs(delta) > 4) {
          setZoom(z=> {
            const next = Math.min(4, Math.max(1, z + delta*0.01))
            if (next <= 1) setPan({ x: 0, y: 0 })
            return next
          })
          lastDistRef.current = dist
        }
      } else {
        lastDistRef.current = dist
      }
      return
    }
    // One-finger drag pans while zoomed (swipe navigation only at zoom 1).
    if (e.touches.length === 1 && zoom > 1 && panStartRef.current) {
      const p = panStartRef.current
      setPan(clampPan(
        { x: p.panX + (e.touches[0].clientX - p.x), y: p.panY + (e.touches[0].clientY - p.y) },
        zoom,
        { width: window.innerWidth, height: window.innerHeight },
      ))
    }
  }
  const handleTouchEnd = (e: React.TouchEvent)=>{
    lastDistRef.current = null
    panStartRef.current = null
    const s = swipeStartRef.current
    swipeStartRef.current = null
    if (!s || e.changedTouches.length === 0) return
    const dx = e.changedTouches[0].clientX - s.x
    const dy = e.changedTouches[0].clientY - s.y
    // While zoomed, drags pan — they never navigate or close.
    if (zoom > 1 && Math.hypot(dx, dy) >= 12) return
    const page = multi && zoom <= 1 ? pageSwipeDecision(dx, dy, performance.now() - s.t) : null
    if (page) {
      setIdx(i => (i + (page === 'next' ? 1 : -1) + images.length) % images.length)
      return
    }
    if (zoom <= 1 && dy > 100 && Math.abs(dy) > Math.abs(dx) * 1.4) { handleClose(); return }
    // Double-tap focal zoom: zoom toward the tapped point, tap again to reset.
    if (!isVideo && !isPdf && Math.hypot(dx, dy) < 12) {
      const now = performance.now()
      if (now - lastTapRef.current < 320) {
        lastTapRef.current = 0
        if (zoom > 1) {
          setZoom(1)
          setPan({ x: 0, y: 0 })
          setOrigin('50% 50%')
        } else {
          setOrigin(`${(e.changedTouches[0].clientX / window.innerWidth) * 100}% ${(e.changedTouches[0].clientY / window.innerHeight) * 100}%`)
          setZoom(2)
        }
      } else {
        lastTapRef.current = now
      }
    }
  }

  const handleClose=()=>{
    if (history.state?.viewer) history.back()
    else onClose()
  }

  if (!cur) return null
  const multi = images.length > 1
  return (
    <div className="fixed inset-0 z-50 bg-black/95 backdrop-blur flex flex-col min-h-0" onTouchStart={handleTouchStart} onTouchMove={handleTouchMove} onTouchEnd={handleTouchEnd}>
      <div className="flex items-center justify-between gap-2 p-3 pt-[max(12px,env(safe-area-inset-top))] text-white border-b border-white/10 shrink-0">
        <span className="text-sm truncate min-w-0 flex-1">{cur.sender ? <><span className="font-semibold">{cur.sender}</span>{cur.time ? <span className="text-white/60"> · {cur.time}</span> : null}</> : cur.name}{multi ? <span className="text-white/60"> · {idx+1}/{images.length}</span> : null}</span>
        <div className="flex items-center gap-1 shrink-0">
          {!isVideo && !isPdf && (
            <>
              <button onClick={()=> setZoom(z=> { const n = Math.max(1, z-0.25); if (n <= 1) setPan({ x: 0, y: 0 }); return n })} className="p-2 hover:bg-white/10 rounded-full min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Zoom out"><ZoomOut className="w-5 h-5"/></button>
              <span className="text-xs w-10 text-center">{Math.round(zoom*100)}%</span>
              <button onClick={()=> setZoom(z=> Math.min(4, z+0.25))} className="p-2 hover:bg-white/10 rounded-full min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Zoom in"><ZoomIn className="w-5 h-5"/></button>
            </>
          )}
          {!cur.noDownload && <button onClick={async()=>{ try{ if (navigator.share) await navigator.share({ url: cur.url, title: cur.name }); else await navigator.clipboard.writeText(cur.url) }catch{} }} className="p-2 hover:bg-white/10 rounded-full min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Share"><Share2 className="w-5 h-5"/></button>}
          {!cur.noDownload && <a href={cur.url} download={cur.name} className="p-2 hover:bg-white/10 rounded-full min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Download"><Download className="w-5 h-5"/></a>}
          <button onClick={handleClose} className="p-2 hover:bg-white/10 rounded-full min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Close viewer"><X className="w-5 h-5"/></button>
        </div>
      </div>
      <div className="flex-1 flex items-center justify-center relative p-2 sm:p-4 overflow-hidden min-h-0 min-w-0 w-full">
        {multi && <button onClick={()=> setIdx(i=> (i-1+images.length)%images.length)} className="absolute left-2 sm:left-4 p-2 sm:p-3 rounded-full bg-white/10 hover:bg-white/20 text-white backdrop-blur z-10 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Previous media"><ChevronLeft className="w-5 h-5 sm:w-6 sm:h-6"/></button>}
        {mediaState === 'loading' && !isPdf && (
          <span className="absolute inset-0 flex items-center justify-center text-white/70" aria-label="Loading media"><Loader2 className="w-8 h-8 animate-spin" /></span>
        )}
        {mediaState === 'error' ? (
          <div className="flex flex-col items-center gap-2 text-white/80 text-sm">
            <ImageOff className="w-8 h-8 opacity-70" />
            <p>Couldn't load this {isVideo ? 'video' : 'image'}.</p>
            <button onClick={()=>{ setMediaState('loading'); setRetryNonce(n=>n+1) }} className="min-h-[44px] px-4 rounded-full bg-white/10 hover:bg-white/20 font-medium">Retry</button>
          </div>
        ) : isVideo ? (
          <video key={retryNonce} src={cur.url} controls autoPlay playsInline onLoadedData={()=>setMediaState('ready')} onError={()=>setMediaState('error')} className="w-full max-w-3xl max-h-full min-w-0 rounded-xl shadow-2xl bg-black object-contain" controlsList={cur.noDownload ? 'nodownload' : undefined} />
        ) : isPdf ? (
          <iframe src={cur.url} title={cur.name} className="w-full max-w-3xl h-full min-w-0 rounded-xl shadow-2xl bg-white" />
        ) : (
          <img key={retryNonce} src={cur.url} alt={cur.caption || cur.name} onLoad={()=>setMediaState('ready')} onError={()=>setMediaState('error')} title="Double-tap toggles zoom. Drag to pan while zoomed." style={{ transform:`translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: origin }} className="max-w-full max-h-full min-w-0 object-contain transition-transform select-none rounded-lg shadow-2xl" draggable={false} />
        )}
        {multi && <button onClick={()=> setIdx(i=> (i+1)%images.length)} className="absolute right-2 sm:right-4 p-2 sm:p-3 rounded-full bg-white/10 hover:bg-white/20 text-white backdrop-blur z-10 min-w-[44px] min-h-[44px] flex items-center justify-center" aria-label="Next media"><ChevronRight className="w-5 h-5 sm:w-6 sm:h-6"/></button>}
      </div>
      <div className="p-3 pb-[max(12px,env(safe-area-inset-bottom))] text-center text-xs text-white/50 border-t border-white/10 shrink-0 truncate px-4">
        {cur.caption ? <span className="block text-sm text-white/90 whitespace-pre-wrap break-words pb-1">{cur.caption}</span> : null}
        {isVideo ? 'Video' : isPdf ? 'PDF' : 'Image'}
        <span className="hidden sm:inline"> • Press Esc or Back to close • Arrow keys to navigate</span>
        <span className="sm:hidden"> • Tap ✕ or Back to close</span>
      </div>
    </div>
  )
}
