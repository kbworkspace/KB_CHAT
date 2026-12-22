/**
 * Phase 20 — voice input via the browser Web Speech API.
 * Feature-detected: browsers without SpeechRecognition (Firefox, some
 * WebViews) simply never show the mic button. Recognition is started
 * only from an explicit tap, so the mic permission prompt is contextual.
 * Note: Chrome sends audio to its speech service — the UI says so.
 */

export type VoiceLang = 'en-IN' | 'ta-IN'

export const VOICE_LANG_KEY = 'kb_ai_voice_lang'

export function voiceInputSupported(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)
    )
  } catch {
    return false
  }
}

export function readVoiceLang(): VoiceLang {
  try {
    return localStorage.getItem(VOICE_LANG_KEY) === 'ta-IN' ? 'ta-IN' : 'en-IN'
  } catch {
    return 'en-IN'
  }
}

export function saveVoiceLang(lang: VoiceLang): void {
  try {
    localStorage.setItem(VOICE_LANG_KEY, lang)
  } catch {}
}

/** Plain-word recognition errors; never blame the user. */
export function voiceErrorMessage(code: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow mic access in your browser settings to use voice input.'
    case 'no-speech':
      return 'No speech heard — tap the mic and try again.'
    case 'audio-capture':
      return 'No microphone was found on this device.'
    case 'network':
      return 'Voice input needs a connection in this browser. Check your network and try again.'
    case 'language-not-supported':
      return 'That language is not supported for voice input in this browser.'
    default:
      return 'Voice input stopped. Tap the mic to try again.'
  }
}

export interface VoiceSession {
  stop: () => void
}

/**
 * Start one recognition session. onText receives interim + final text
 * (full transcript so far). Returns null when unsupported.
 */
export function startVoiceInput(opts: {
  lang: VoiceLang
  onText: (text: string, isFinal: boolean) => void
  onError: (message: string) => void
  onEnd: () => void
}): VoiceSession | null {
  const Ctor =
    (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
  if (!Ctor) return null
  const rec = new Ctor()
  rec.lang = opts.lang
  rec.interimResults = true
  rec.continuous = false
  rec.maxAlternatives = 1
  let ended = false
  const finish = () => {
    if (ended) return
    ended = true
    opts.onEnd()
  }
  rec.onresult = (event: any) => {
    let text = ''
    let isFinal = false
    for (let i = 0; i < event.results.length; i++) {
      text += event.results[i][0]?.transcript ?? ''
      if (event.results[i].isFinal) isFinal = true
    }
    if (text.trim()) opts.onText(text, isFinal)
  }
  rec.onerror = (event: any) => {
    if (event?.error !== 'aborted') opts.onError(voiceErrorMessage(String(event?.error || '')))
    finish()
  }
  rec.onend = finish
  try {
    rec.start()
  } catch {
    opts.onError(voiceErrorMessage(''))
    return null
  }
  return {
    stop: () => {
      try {
        rec.stop()
      } catch {}
    },
  }
}
