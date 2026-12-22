import { memo, useState, Children, isValidElement } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { Check, Copy, ImageOff } from 'lucide-react'

/**
 * Shared AI-response renderer: headings, lists (nested), tables, quotes,
 * inline code, fenced code (copy button, own horizontal scroll), hr, links.
 * No raw HTML is ever rendered (no rehype-raw), so AI output can't inject
 * markup. Tables/code scroll *inside* their wrapper — never the page.
 * Markdown images: external URLs are blocked by default (see MarkdownImage).
 */
function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable — leave the button as-is */
    }
  }
  return (
    <div className="ai-code-block my-2 min-w-0 max-w-full rounded-xl border border-border/60 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-border/40">
        <span className="text-[11px] font-medium text-muted-foreground">{lang || 'code'}</span>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1 min-h-[44px] px-2 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
          aria-label="Copy code"
        >
          {copied ? <Check className="w-3 h-3 text-green-500" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="m-0 p-3 overflow-x-auto text-xs leading-relaxed overscroll-contain">
        <code className="font-mono whitespace-pre">{code}</code>
      </pre>
    </div>
  )
}

/**
 * Markdown-image policy: model output must not make the browser fetch
 * arbitrary external URLs (tracking pixels / IP + referrer leaks). Only
 * same-origin (relative, or absolute matching `window.location.origin`),
 * `data:image/…`, and `blob:` images render as live <img>; anything else
 * becomes a non-loading placeholder chip (host + "External image blocked")
 * that loads only on an explicit "Load image" click. App-generated images
 * (AiArtDialog preview, KBAIPage GeneratedImage) use their own <img> tags
 * and never pass through AiMarkdown, so that flow is unaffected.
 */
/**
 * URL transform for react-markdown: same safe defaults as upstream
 * (http/https/mailto/relative pass, javascript:/vbscript:/file: stripped)
 * plus `data:image/…`, which upstream strips before MarkdownImage can
 * apply the same-origin policy in isRenderableImageSrc.
 */
function aiUrlTransform(url: string): string {
  const s = url.trim()
  if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(s)) return s
  if (/^(https?|mailto):/i.test(s)) return s
  if (s.startsWith('#')) return s
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return s
  return ''
}

function isRenderableImageSrc(src: string): boolean {
  const s = src.trim()
  if (!s) return false
  const lower = s.toLowerCase()
  if (lower.startsWith('data:image/') || lower.startsWith('blob:')) return true
  if (s.startsWith('//')) return false // protocol-relative → external host
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return true // relative → same-origin
  try {
    if (typeof window === 'undefined' || !window.location?.origin) return false
    return new URL(s).origin === window.location.origin
  } catch {
    return false
  }
}

function imageHost(src: string): string {
  try {
    return new URL(src).host || 'external host'
  } catch {
    try {
      return new URL(src, 'https://placeholder.invalid').host || 'external host'
    } catch {
      return 'external host'
    }
  }
}

function MarkdownImage({ src, alt, title }: any) {
  const [show, setShow] = useState(false)
  const s = typeof src === 'string' ? src.trim() : ''
  const label = typeof alt === 'string' && alt.trim() ? alt : 'image'
  if (!s) return <span className="text-muted-foreground italic">[{label}]</span>
  if (show || isRenderableImageSrc(s)) {
    return (
      <img
        src={s}
        alt={label}
        title={typeof title === 'string' ? title : undefined}
        loading="lazy"
        referrerPolicy="no-referrer"
        className="my-2 max-w-full rounded-xl border border-border/60"
      />
    )
  }
  return (
    <span
      className="my-1.5 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border border-border/60 bg-primary/10 px-2.5 py-1.5 text-xs text-muted-foreground align-middle"
      title={label}
    >
      <ImageOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span className="font-medium break-all">{imageHost(s)}</span>
      <span>External image blocked</span>
      <button
        type="button"
        onClick={() => setShow(true)}
        className="font-medium text-primary hover:underline min-h-[44px] px-2"
      >
        Load image
      </button>
    </span>
  )
}

const components = {
  h1: ({ children }: any) => (
    <h1 className="text-base font-bold mt-3 mb-1.5 first:mt-0">{children}</h1>
  ),
  h2: ({ children }: any) => (
    <h2 className="text-[15px] font-bold mt-3 mb-1.5 first:mt-0">{children}</h2>
  ),
  h3: ({ children }: any) => (
    <h3 className="text-sm font-semibold mt-2.5 mb-1 first:mt-0">{children}</h3>
  ),
  h4: ({ children }: any) => (
    <h4 className="text-sm font-semibold mt-2 mb-1 first:mt-0">{children}</h4>
  ),
  p: ({ children }: any) => <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }: any) => (
    <ul className="my-1.5 ml-4 list-disc space-y-1 marker:text-primary">{children}</ul>
  ),
  ol: ({ children }: any) => (
    <ol className="my-1.5 ml-4 list-decimal space-y-1 marker:text-primary">{children}</ol>
  ),
  li: ({ children }: any) => <li className="pl-0.5 [&>ul]:mt-1 [&>ol]:mt-1">{children}</li>,
  a: ({ href, children }: any) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline underline-offset-2 break-all"
    >
      {children}
    </a>
  ),
  img: MarkdownImage,
  blockquote: ({ children }: any) => (
    <blockquote className="my-2 border-l-2 border-primary/50 pl-3 text-muted-foreground italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-3 border-border" />,
  table: ({ children }: any) => (
    <div className="my-2 -mx-1 px-1 min-w-0 max-w-full overflow-x-auto overscroll-contain">
      <table className="w-full border-collapse text-[13px]">{children}</table>
    </div>
  ),
  thead: ({ children }: any) => <thead className="bg-primary/10">{children}</thead>,
  th: ({ children }: any) => (
    <th className="border border-border/60 px-2.5 py-1.5 text-left font-semibold whitespace-nowrap">
      {children}
    </th>
  ),
  td: ({ children }: any) => (
    <td className="border border-border/40 px-2.5 py-1.5 align-top">{children}</td>
  ),
  // Inline code only — fenced blocks are handled by `pre` below.
  code: ({ className, children }: any) => (
    <code className="rounded bg-primary/15 px-1 py-0.5 font-mono text-[12px] break-words">
      {children}
    </code>
  ),
  pre: ({ children }: any) => {
    const child = Children.count(children) === 1 ? (Children.toArray(children)[0] as any) : null
    const props = isValidElement(child) ? (child.props as any) : {}
    const lang = (/language-([\w+-]+)/.exec(props.className || '') || [])[1] || ''
    const code = Array.isArray(props.children)
      ? props.children.map((c: any) => (typeof c === 'string' ? c : '')).join('')
      : typeof props.children === 'string'
        ? props.children
        : ''
    return <CodeBlock code={code.replace(/\n$/, '')} lang={lang} />
  },
}

function AiMarkdownBase({ text, className }: { text: string; className?: string }) {
  return (
    <div className={`ai-markdown min-w-0 max-w-full break-words text-sm leading-relaxed ${className || ''}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components} urlTransform={aiUrlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

const AiMarkdown = memo(AiMarkdownBase)
export default AiMarkdown
