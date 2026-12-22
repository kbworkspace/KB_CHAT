/** Read-aloud (Text-to-Speech) via the browser Web Speech API.
 * Zero backend: speech happens on-device. Phase 20: long answers are
 * spoken in sentence chunks instead of being cut at 500 chars, markdown
 * syntax is stripped, and Tamil-script text uses a Tamil voice. */

export function speechSupported(): boolean {
  try {
    return typeof window !== 'undefined' && 'speechSynthesis' in window
  } catch {
    return false
  }
}

export function stopSpeak(): void {
  try {
    window.speechSynthesis?.cancel()
  } catch {}
}

/** Strip markdown so the voice does not read asterisks and hashes. */
export function speakableText(text: string): string {
  return (text || '')
    .replace(/```[\s\S]*?```/g, ' Code block skipped. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Split into <=220-char sentence chunks (long utterances stall on
 * some Android WebViews; queued chunks keep speaking). */
export function speechChunks(text: string, max = 220): string[] {
  const clean = speakableText(text)
  if (!clean) return []
  const sentences = clean.match(/[^.!?।]+[.!?।]*\s*/g) || [clean]
  const chunks: string[] = []
  let current = ''
  for (const sentence of sentences) {
    const s = sentence.trim()
    if (!s) continue
    if (s.length > max) {
      if (current) chunks.push(current)
      current = ''
      for (let i = 0; i < s.length; i += max) chunks.push(s.slice(i, i + max))
    } else if ((current + ' ' + s).trim().length <= max) {
      current = (current + ' ' + s).trim()
    } else {
      if (current) chunks.push(current)
      current = s
    }
  }
  if (current) chunks.push(current)
  return chunks
}

export function speechLang(text: string): string {
  const tamil = (text.match(/[\u0B80-\u0BFF]/g) || []).length
  return tamil > 10 ? 'ta-IN' : 'en-IN'
}

/** Speak text; returns false when unsupported. `onEnd` fires when done. */
export function speakText(text: string, onEnd?: () => void): boolean {
  try {
    const synth = window.speechSynthesis
    if (!synth) return false
    synth.cancel()
    const chunks = speechChunks(text)
    if (!chunks.length) return false
    const Ctor =
      (window as any).SpeechSynthesisUtterance || (window as any).webkitSpeechSynthesisUtterance
    if (!Ctor) return false
    const lang = speechLang(text)
    chunks.forEach((chunk, i) => {
      const u = new Ctor(chunk)
      u.rate = 1
      u.lang = lang
      if (onEnd && i === chunks.length - 1) {
        u.onend = onEnd
        u.onerror = onEnd
      }
      synth.speak(u)
    })
    return true
  } catch {
    return false
  }
}
