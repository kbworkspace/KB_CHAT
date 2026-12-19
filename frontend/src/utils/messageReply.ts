import { prettyPreview } from './messageEffects'

export interface ReplyTarget {
  id: number
  content: string
  sender: string
}

type ReplyMessage = {
  id: number
  content?: string | null
  sender_id?: number | null
  sender_display_name?: string | null
  sender_username?: string | null
  is_deleted?: boolean | null
  is_encrypted?: boolean | null
  view_once?: boolean | null
}

export interface ReplyNameContext {
  currentUserId?: number | null
  currentUserName?: string | null
  isGroup?: boolean | null
  conversationTitle?: string | null
  members?: Array<{
    user_id?: number | null
    id?: number | null
    display_name?: string | null
    username?: string | null
  }> | null
}

const cleanName = (value?: string | null) => {
  const name = value?.trim()
  return name && name.toLowerCase() !== 'unknown' ? name : null
}

/** Deleted placeholders are not replyable; every other visible message is. */
export function canReplyToMessage(message: Pick<ReplyMessage, 'is_deleted'>): boolean {
  return !message.is_deleted
}

export function replySenderName(message: ReplyMessage, context: ReplyNameContext = {}): string {
  const members = context.members || []
  const member =
    message.sender_id != null
      ? members.find((m) => (m.user_id ?? m.id) === message.sender_id)
      : undefined

  if (context.currentUserId != null && message.sender_id === context.currentUserId) {
    return (
      cleanName(context.currentUserName) ||
      cleanName(message.sender_display_name) ||
      cleanName(member?.display_name) ||
      cleanName(message.sender_username) ||
      cleanName(member?.username) ||
      'You'
    )
  }

  const direct =
    cleanName(message.sender_display_name) ||
    cleanName(member?.display_name) ||
    cleanName(message.sender_username) ||
    cleanName(member?.username)
  if (direct) return direct

  // Legacy 1:1 rows sometimes carry no sender name fields at all. The only
  // other member — or the conversation title the user already sees — is the
  // sender; never call that known person "Unknown".
  if (!context.isGroup) {
    const other =
      members.find(
        (m) =>
          (m.user_id ?? m.id) != null &&
          (m.user_id ?? m.id) !== context.currentUserId,
      ) ||
      (context.currentUserId == null && members.length === 1 ? members[0] : undefined)
    return (
      cleanName(other?.display_name) ||
      cleanName(other?.username) ||
      cleanName(context.conversationTitle) ||
      'Unknown'
    )
  }

  return 'Unknown'
}

export function replyTargetForMessage(
  message: ReplyMessage,
  context: ReplyNameContext = {},
): ReplyTarget {
  return {
    id: message.id,
    content: message.is_encrypted
      ? '🔒 Encrypted message'
      : message.view_once && !message.content
        ? '👁 View-once message'
        : prettyPreview(message.content || ''),
    sender: replySenderName(message, context),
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
