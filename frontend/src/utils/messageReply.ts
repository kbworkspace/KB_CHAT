import { prettyPreview } from './messageEffects'

export interface ReplyTarget {
  id: number
  content: string
  sender: string
}

type ReplyMessage = {
  id: number
  content?: string | null
  sender_display_name?: string | null
  is_deleted?: boolean | null
  is_encrypted?: boolean | null
  view_once?: boolean | null
}

/** Deleted placeholders are not replyable; every other visible message is. */
export function canReplyToMessage(message: Pick<ReplyMessage, 'is_deleted'>): boolean {
  return !message.is_deleted
}

export function replyTargetForMessage(message: ReplyMessage): ReplyTarget {
  return {
    id: message.id,
    content: message.is_encrypted
      ? '🔒 Encrypted message'
      : message.view_once && !message.content
        ? '👁 View-once message'
        : prettyPreview(message.content || ''),
    sender: message.sender_display_name || 'Unknown',
  }
}

/** Edit is only offered when the composer can actually edit the text. */
export function canEditMessage(
  message: Pick<ReplyMessage, 'is_deleted' | 'is_encrypted' | 'view_once'>,
  isOwn: boolean,
  isMedia: boolean,
): boolean {
  return isOwn && !message.is_deleted && !message.is_encrypted && !message.view_once && !isMedia
}

export function canDeleteMessage(message: Pick<ReplyMessage, 'is_deleted'>, isOwn: boolean): boolean {
  return isOwn && !message.is_deleted
}
