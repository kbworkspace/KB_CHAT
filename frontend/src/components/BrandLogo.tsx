import { useId } from 'react'

/**
 * Kronizen brand mark: a faceted origami bird — violet/cyan wings,
 * gold beak carrying a spark. Messages flying free, calm in motion.
 * Pure inline SVG, paints instantly at any size, no PNG flash.
 */
export function BrandLogo({ size = 36 }: { size?: number }) {
  const uid = useId().replace(/:/g, '')
  return (
    <span className="brand-logo" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 512 512" className="brand-logo-mark" focusable="false">
        <defs>
          <linearGradient id={`${uid}g0`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9a7cf0" /><stop offset="1" stopColor="#5b3ec4" /></linearGradient>
          <linearGradient id={`${uid}g1`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f2d38a" /><stop offset="1" stopColor="#d9a94e" /></linearGradient>
          <linearGradient id={`${uid}g2`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8a6fe8" /><stop offset="1" stopColor="#5438b8" /></linearGradient>
          <linearGradient id={`${uid}g3`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6d4bd8" /><stop offset="1" stopColor="#3d2f96" /></linearGradient>
          <linearGradient id={`${uid}g4`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#5b48c4" /><stop offset="1" stopColor="#33267e" /></linearGradient>
          <linearGradient id={`${uid}g5`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#4a3aa8" /><stop offset="1" stopColor="#2c2070" /></linearGradient>
          <linearGradient id={`${uid}g6`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9be8f2" /><stop offset="1" stopColor="#45b8d4" /></linearGradient>
          <linearGradient id={`${uid}g7`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#a68ef2" /><stop offset="1" stopColor="#6d4bd8" /></linearGradient>
          <linearGradient id={`${uid}g8`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6fd3e7" /><stop offset="1" stopColor="#2e8fc4" /></linearGradient>
          <linearGradient id={`${uid}g9`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#45b8d4" /><stop offset="1" stopColor="#1f6fa8" /></linearGradient>
          <linearGradient id={`${uid}g10`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8fe0ee" /><stop offset="1" stopColor="#3aa7c9" /></linearGradient>
          <linearGradient id={`${uid}g11`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f2d38a" /><stop offset="1" stopColor="#d9a94e" /></linearGradient>
          <linearGradient id={`${uid}g12`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8a6fe8" /><stop offset="1" stopColor="#5438b8" /></linearGradient>
          <linearGradient id={`${uid}g13`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#9be8f2" /><stop offset="1" stopColor="#45b8d4" /></linearGradient>
          <linearGradient id={`${uid}g14`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f2d38a" /><stop offset="1" stopColor="#d9a94e" /></linearGradient>
          <linearGradient id={`${uid}g15`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#f2d38a" /><stop offset="1" stopColor="#c48f35" /></linearGradient>
          <linearGradient id={`${uid}g16`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6d4bd8" /><stop offset="1" stopColor="#3d2f96" /></linearGradient>
          <linearGradient id={`${uid}g17`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8a6fe8" /><stop offset="1" stopColor="#5438b8" /></linearGradient>
          <linearGradient id={`${uid}g18`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6fd3e7" /><stop offset="1" stopColor="#2e8fc4" /></linearGradient>
        </defs>
        <rect width="512" height="512" rx="116" fill="#07070d" />
        <polygon points="212,80 288,278 232,220" fill={`url(#${uid}g0)`} />
        <polygon points="212,80 246,182 232,220" fill={`url(#${uid}g1)`} />
        <polygon points="64,140 232,220 132,302" fill={`url(#${uid}g2)`} />
        <polygon points="64,140 180,196 132,302" fill={`url(#${uid}g3)`} />
        <polygon points="232,220 262,322 132,302" fill={`url(#${uid}g4)`} />
        <polygon points="132,302 262,322 208,376" fill={`url(#${uid}g5)`} />
        <polygon points="232,220 288,278 262,322" fill={`url(#${uid}g6)`} />
        <polygon points="288,278 332,232 262,322" fill={`url(#${uid}g7)`} />
        <polygon points="262,322 332,232 404,292" fill={`url(#${uid}g8)`} />
        <polygon points="262,322 404,292 340,394" fill={`url(#${uid}g9)`} />
        <polygon points="262,322 340,394 208,376" fill={`url(#${uid}g10)`} />
        <polygon points="208,376 340,394 320,408 198,390" fill={`url(#${uid}g11)`} />
        <polygon points="332,232 398,188 374,254" fill={`url(#${uid}g12)`} />
        <polygon points="398,188 418,222 374,254" fill={`url(#${uid}g13)`} />
        <polygon points="332,232 374,254 404,292" fill={`url(#${uid}g14)`} />
        <polygon points="416,220 466,234 408,256" fill={`url(#${uid}g15)`} />
        <polygon points="190,348 208,376 88,394" fill={`url(#${uid}g16)`} />
        <polygon points="208,376 88,394 152,454" fill={`url(#${uid}g17)`} />
        <polygon points="208,376 152,454 190,348" fill={`url(#${uid}g18)`} />
        <polygon points="474,165 478.18,179.82 493,184 478.18,188.18 474,203 469.82,188.18 455,184 469.82,179.82" fill="#f2d38a" />
        <circle cx="444" cy="158" r="5" fill="#f2d38a" />
      </svg>
    </span>
  )
}
