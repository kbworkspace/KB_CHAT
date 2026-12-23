import React from 'react'

/**
 * Phase 27 in-chat search highlighting. Splits `text` into plain and
 * matched segments for every whitespace-separated query term
 * (case-insensitive, regex-escaped so "a+b" or "(hi)" match literally),
 * then renders matches inside semantic <mark> elements.
 */
export interface HighlightSegment {
  text: string
  match: boolean
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function highlightSegments(text: string, query: string): HighlightSegment[] {
  const terms = (query || '').trim().split(/\s+/).filter(Boolean)
  if (!text || terms.length === 0) return [{ text: text || '', match: false }]
  // Longest term first so overlapping terms prefer the fuller match.
  const pattern = terms
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')
  const re = new RegExp(`(${pattern})`, 'gi')
  const parts = text.split(re).filter((p) => p !== '')
  const lowered = new Set(terms.map((t) => t.toLowerCase()))
  return parts.map((p) => ({ text: p, match: lowered.has(p.toLowerCase()) }))
}

export function HighlightedText({ text, query }: { text: string; query: string }) {
  const segments = highlightSegments(text, query)
  return (
    <>
      {segments.map((seg, i) =>
        seg.match ? (
          <mark key={i} className="bg-primary/25 text-inherit rounded-[3px] px-px">
            {seg.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        ),
      )}
    </>
  )
}
