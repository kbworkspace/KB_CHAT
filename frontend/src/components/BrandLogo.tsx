import { useId, useState } from 'react'

/**
 * Brand mark with an inline SVG fallback painted immediately, so the
 * 122 kB PNG never flashes as a blank black square while it loads.
 * The PNG fades in over the identical-geometry mark once decoded;
 * if it fails, the SVG simply remains.
 */
export function BrandLogo({ size = 36 }: { size?: number }) {
  const [loaded, setLoaded] = useState(false)
  const gradientId = useId().replace(/:/g, '')
  return (
    <span
      className="brand-logo"
      style={{ width: size, height: size }}
      aria-hidden="true"
      data-loaded={loaded || undefined}
    >
      <svg viewBox="0 0 24 24" className="brand-logo-mark" focusable="false">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f6d27a" />
            <stop offset="1" stopColor="#f5f5f7" />
          </linearGradient>
        </defs>
        <rect width="24" height="24" rx="5.5" fill="#17171f" />
        <path
          fill={`url(#${gradientId})`}
          d="M12 2L2 7h5v10h4v-5h5v5h4v-10h-5v5h-4v-10h-5v5H5v-5H2z"
        />
        <path fill={`url(#${gradientId})`} d="M2 17l5.5 3v3h2v-3L2 23v-3z" />
      </svg>
      <img
        src="/krizen-logo.png"
        alt=""
        width={size}
        height={size}
        fetchPriority="high"
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        className={`brand-logo-img ${loaded ? 'is-loaded' : ''}`}
      />
    </span>
  )
}
