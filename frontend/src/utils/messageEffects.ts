/** Full-screen message effects (confetti, hearts, fireworks, slam).
 * Local-only delight: firing plays the effect on this device, no protocol
 * or backend change needed. Incoming messages auto-trigger via keywords.
 */

import { stripFormatting } from './formattedText'

export type EffectKind = 'confetti' | 'hearts' | 'fireworks' | 'slam'

/** A fixed celebration, or a custom emoji burst (e.g. the reacted emoji). */
export type EffectPayload = { kind: EffectKind } | { emojis: string[] }

type Listener = (payload: EffectPayload) => void

const listeners = new Set<Listener>()

export function onEffect(fn: Listener): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

function emit(payload: EffectPayload): void {
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    listeners.forEach((fn) => {
      try {
        fn(payload)
      } catch {}
    })
  } catch {}
}

export function fireEffect(kind: EffectKind): void {
  emit({ kind })
}

/** Burst of arbitrary emoji (e.g. explosion of the exact reacted emoji). */
export function fireEmojiBurst(emojis: string[]): void {
  if (!emojis.length) return
  emit({ emojis: emojis.slice(0, 8) })
}

/** Small greetings that auto-celebrate on arrival (short texts only). */
const GREETINGS: { kind: EffectKind; test: RegExp }[] = [
  { kind: 'fireworks', test: /^good\s?night\b/i },
  {
    kind: 'confetti',
    test: /^(hi+|hello+|hey+|he+y+|good\s?(morning|afternoon|evening)|morning|welcome|vanakkam|namaste)\b/i,
  },
]

/** Returns the effect a message text should trigger, if any. */
export function effectForText(text: string | null | undefined): EffectKind | null {
  if (!text) return null
  const t = text.trim()
  if (t.length === 0 || t.length > 30) return null
  const hit = GREETINGS.find((k) => k.test.test(t))
  return hit ? hit.kind : null
}

/** Trailing tag carrying a sender-chosen effect to the receiver, e.g. ` [fx:confetti]`.
 * Always stripped before display (see stripFxMarker). */
const FX_MARKER_RE = / \[fx:(confetti|hearts|fireworks|slam)\]\s*$/

export function withFxMarker(body: string, kind: EffectKind): string {
  return `${body.replace(/\s+$/, '')} [fx:${kind}]`
}

/** Effect requested by the sender via marker tag, if any. */
export function parseFxMarker(text: string | null | undefined): EffectKind | null {
  if (!text) return null
  const m = FX_MARKER_RE.exec(text)
  return m ? (m[1] as EffectKind) : null
}

export interface ContactCard {
  user_id?: number
  username?: string
  display_name?: string
  avatar_url?: string | null
}

/** Parsed contact card (`type: 'contact'` messages carry JSON content). */
export function parseContactCard(text: any): ContactCard | null {
  if (typeof text !== 'string' || !text.startsWith('{')) return null
  try {
    const o = JSON.parse(text)
    if (o && typeof o === 'object' && o.contact && typeof o.contact === 'object') {
      return o.contact as ContactCard
    }
  } catch {}
  return null
}

/** Display text with any effect marker removed. Safe on any input. */
export function stripFxMarker(text: any): any {
  return typeof text === 'string' ? text.replace(FX_MARKER_RE, '') : text
}

/** Sidebar/preview-safe text: effect markers stripped, game messages
 * (including ones sent before moves were hidden) shown as pretty labels. */
export function prettyPreview(text: any): any {
  if (typeof text !== 'string' || !text) return text
  const clean = stripFxMarker(text)
  const contact = parseContactCard(clean)
  if (contact) {
    return `👤 ${contact.display_name || contact.username || 'Contact'}${
      contact.username && contact.display_name !== contact.username ? ` (@${contact.username})` : ''
    }`
  }
  if (/\[live:\d+\]/.test(clean)) return '📍 Live location'
  if (/^Video \d+:\d\d$/.test(clean)) return '🎥 Video message'
  if (clean.startsWith('🎮TTT:move:') || clean.startsWith('🎮RPS:move:') || clean.startsWith('🎮C4:move:') || clean.startsWith('🎮EMOJI:move:') || clean.startsWith('🎮CHESS:move:') || clean.startsWith('🎮TOD:spin:') || clean.startsWith('🎮TOD:done:') || clean.startsWith('🎮WC:word:') || clean.startsWith('🎮WT:move:') || clean.startsWith('🎮MYS:clue:') || clean.startsWith('🎮MYS:accuse:') || clean.startsWith('🎮MYS:done:')) return '🎮 Game move'
  if (clean.startsWith('🎮TTT:new')) return '🎮 Tic-tac-toe challenge'
  if (clean.startsWith('🎮RPS:new')) return '✊ Rock-paper-scissors'
  if (clean.startsWith('🎮C4:new')) return '🔴 Connect Four'
  if (clean.startsWith('🎮CHESS:new')) return '♞ Chess challenge'
  if (clean.startsWith('🎮TOD:new')) return '🎡 Truth or dare'
  if (clean.startsWith('🎮WT:new')) return '📺 Watch together'
  if (['🎮EMOJI:new','🎮WC:new','🎮MYS:new','🎮TH:new'].some(p => clean.startsWith(p))) return '🎮 Game no longer available'
  return stripFormatting(clean)
}

/** True for tic-tac-toe move messages (hidden from history, live on the board). */
export function isTTTTMove(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith('🎮TTT:move:')
}

/** True for rock-paper-scissors throw messages (hidden the same way). */
export function isRpsMove(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith('🎮RPS:move:')
}

/** True for Connect Four drop messages (hidden the same way). */
export function isC4Move(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith('🎮C4:move:')
}

/** True for emoji-movie guess messages (hidden the same way). */
export function isEmojiMove(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith('🎮EMOJI:move:')
}

/** True for chess move messages (hidden the same way). */
export function isChessMove(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith('🎮CHESS:move:')
}

/** True for truth-or-dare spin/done messages (hidden the same way). */
export function isTodMove(text: unknown): boolean {
  return (
    typeof text === 'string' &&
    (text.startsWith('🎮TOD:spin:') || text.startsWith('🎮TOD:done:'))
  )
}

/** True for word-chain word messages (hidden the same way). */
export function isWcMove(text: unknown): boolean {
  return typeof text === 'string' && text.startsWith('🎮WC:word:')
}

/** True for any hidden game-state message (any game). */
export function isGameMoveMsg(text: unknown): boolean {
  return (
    isTTTTMove(text) ||
    isRpsMove(text) ||
    isC4Move(text) ||
    isEmojiMove(text) ||
    isChessMove(text) ||
    isTodMove(text) ||
    isWcMove(text) ||
    (typeof text === 'string' && text.startsWith('🎮WT:move:')) ||
    (typeof text === 'string' &&
      (text.startsWith('🎮MYS:clue:') || text.startsWith('🎮MYS:accuse:') || text.startsWith('🎮MYS:done:'))) ||
    (typeof text === 'string' &&
      (text.startsWith('🎮TH:found:') || text.startsWith('🎮TH:done:')))
  )
}

const GAME_CARD_PREFIXES = [
  '🎮TTT:new',
  '🎮RPS:new',
  '🎮C4:new',
  '🎮EMOJI:new',
  '🎮CHESS:new',
  '🎮TOD:new',
  '🎮WC:new',
  '🎮WT:new',
  '🎮MYS:new',
  '🎮TH:new',
]

/** True for a rendered game card (challenge message). Action menus stay
 * off these — the card itself is the whole interaction. */
export function isGameCardMsg(msg: any): boolean {
  if (!msg || msg.is_deleted) return false
  const text = typeof msg.content === 'string' ? msg.content : ''
  return GAME_CARD_PREFIXES.some((p) => text.startsWith(p))
}

function attachmentMime(a: any): string {
  return typeof a?.mime_type === 'string' ? a.mime_type : ''
}

/** True when the message carries real image/video attachments. */
export function isMediaMsg(msg: any): boolean {
  if (!msg || msg.is_deleted) return false
  const atts = Array.isArray(msg.attachments) ? msg.attachments.filter(Boolean) : []
  return atts.some((a) => {
    const m = attachmentMime(a).toLowerCase()
    return m.startsWith('image/') || m.startsWith('video/')
  })
}

const MILESTONE_KEY = 'kb_msg_milestones'

/** Chat milestones: every 100 messages earns one celebration.
 * Returns the crossed hundred (e.g. 300) when a genuinely NEW arrival
 * pushes past it, else null. First sight only sets the baseline silently.
 * Survives reloads via localStorage. */
export function checkChatMilestone(convId: number, len: number): number | null {
  try {
    const raw = localStorage.getItem(MILESTONE_KEY)
    const map = raw ? JSON.parse(raw) : {}
    const prev = typeof map[String(convId)] === 'number' ? map[String(convId)] as number : null
    if (prev == null) {
      map[String(convId)] = len
      localStorage.setItem(MILESTONE_KEY, JSON.stringify(map))
      return null
    }
    const crossed = Math.floor(len / 100) * 100
    if (crossed > prev && crossed > 0) {
      map[String(convId)] = len
      localStorage.setItem(MILESTONE_KEY, JSON.stringify(map))
      return crossed
    }
    if (len > prev) {
      map[String(convId)] = len
      localStorage.setItem(MILESTONE_KEY, JSON.stringify(map))
    }
    return null
  } catch {
    return null
  }
}

export const EFFECT_OPTIONS: { kind: EffectKind; emoji: string; label: string }[] = [
  { kind: 'confetti', emoji: '🎉', label: 'Confetti' },
  { kind: 'hearts', emoji: '💕', label: 'Hearts' },
  { kind: 'fireworks', emoji: '🎆', label: 'Fireworks' },
  { kind: 'slam', emoji: '💥', label: 'Slam' },
]
