import { useEffect, useState } from 'react'
import { Pin, X } from 'lucide-react'
import { prettyPreview } from '../utils/messageEffects'
import { ConfirmDialog } from './ConfirmDialog'

/**
 * Phase 30 — WhatsApp-style pinned bar pinned under the chat header
 * (replaces the old "Pinned messages" overflow-menu entry + panel as the
 * way in; the panel code stays in ChatPanels but is no longer reachable
 * from the menu).
 *
 * Tap: jump to the shown message (the store's guarded jumpToMessageId,
 * same mechanism search/saved use, with its flash highlight), then cycle
 * to the next pinned message so repeated taps walk through all of them.
 * Segments on the left show position/count; the X unpins after the
 * shared ConfirmDialog. Backend rule (messages.py pin/unpin): ANY
 * conversation member may pin/unpin — not just creator/admin — so the X
 * is shown to everyone, matching the message-menu Pin/Unpin.
 */

export function pinnedPreview(msg: any): string {
  if (!msg) return ''
  if (msg.is_deleted) return 'Deleted message'
  if (msg.is_encrypted) return '🔒 Encrypted message'
  const text = prettyPreview(msg.content)
  if (typeof text === 'string' && text.trim()) return text.trim()
  const atts = Array.isArray(msg.attachments) ? msg.attachments : []
  const mime = String(atts[0]?.mime_type || '')
  if (msg.message_type === 'voice' || mime.startsWith('audio/')) return '🎤 Voice message'
  if (mime.startsWith('image/')) return '📷 Photo'
  if (mime.startsWith('video/')) return '🎥 Video'
  if (atts.length) return `📎 ${atts[0]?.original_filename || 'Document'}`
  if (msg.message_type && msg.message_type !== 'text') return 'Message'
  return 'Pinned message'
}

export function pinnedSender(msg: any, currentUserId?: number): string {
  if (msg?.sender_id != null && currentUserId != null && msg.sender_id === currentUserId) return 'You'
  return msg?.sender_display_name || msg?.sender_username || 'Pinned message'
}

/** Index shown after a tap: advance with wrap (single pin stays put). */
export function nextPinnedIndex(current: number, count: number): number {
  if (count <= 1) return 0
  return (current + 1) % count
}

export function PinnedBar({
  messages,
  currentUserId,
  onJump,
  onUnpin,
}: {
  messages: any[]
  currentUserId?: number
  onJump: (msg: any) => void
  onUnpin: (msg: any) => void
}) {
  const [index, setIndex] = useState(0)
  const [confirming, setConfirming] = useState<any | null>(null)

  // Keep the shown pin valid as pins are added/removed underneath us.
  useEffect(() => {
    setIndex((i) => (messages.length === 0 ? 0 : Math.min(i, messages.length - 1)))
  }, [messages.length])

  if (!messages.length) return null
  const safeIndex = Math.min(index, messages.length - 1)
  const msg = messages[safeIndex]
  const sender = pinnedSender(msg, currentUserId)
  const preview = pinnedPreview(msg)
  const countLabel = messages.length > 1 ? ` ${safeIndex + 1} of ${messages.length}` : ''

  return (
    <>
      <div className="kz30-pinned" role="region" aria-label={`Pinned messages${countLabel}`}>
        <span className="kz30-pinned-segments" aria-hidden="true">
          {messages.map((m: any, i: number) => (
            <span key={m.id ?? i} className={i === safeIndex ? 'is-active' : ''} />
          ))}
        </span>
        <button
          type="button"
          className="kz30-pinned-main"
          aria-label={`Pinned message${countLabel} from ${sender}: ${preview}. Tap to view${messages.length > 1 ? ', tap again for the next pinned message' : ''}.`}
          onClick={() => {
            onJump(msg)
            setIndex((i) => nextPinnedIndex(i, messages.length))
          }}
        >
          <Pin className="kz30-pinned-icon" aria-hidden="true" />
          <span className="kz30-pinned-text">
            <span className="kz30-pinned-sender">
              {sender}
              {messages.length > 1 && (
                <span className="kz30-pinned-count">{safeIndex + 1}/{messages.length}</span>
              )}
            </span>
            <span className="kz30-pinned-preview">{preview}</span>
          </span>
        </button>
        <button
          type="button"
          className="kz30-pinned-unpin"
          aria-label={`Unpin message from ${sender}`}
          title="Unpin"
          onClick={() => setConfirming(msg)}
        >
          <X aria-hidden="true" />
        </button>
      </div>
      {confirming && (
        <ConfirmDialog
          title="Unpin this message?"
          body="It will no longer stay at the top of this chat for everyone."
          confirmLabel="Unpin"
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            const target = confirming
            setConfirming(null)
            onUnpin(target)
          }}
        />
      )}
    </>
  )
}
