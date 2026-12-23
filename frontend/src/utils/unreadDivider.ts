/**
 * Phase 27 unread divider. Pure helper: given the snapshot taken when a
 * conversation was opened (unread count + last-read cursor, captured
 * BEFORE mark-read zeroes them) and the currently loaded messages,
 * decide where the "N unread messages" divider goes.
 *
 * Mirrors the backend unread definition (conversations.py): messages
 * after last_read_message_id, not sent by me, not deleted.
 *
 * Returns null (no divider — never a fake one) when:
 *  - the snapshot count is 0 / missing;
 *  - no loaded message is unread (unread may sit outside the window);
 *  - older messages exist beyond the loaded window AND the read cursor
 *    is not inside the window, so earlier unread messages may be
 *    unloaded and the first loaded unread is not provably the first.
 */
export interface UnreadSnapshot {
  convId: number
  count: number
  lastReadMessageId: number | null
}

export interface UnreadDivider {
  firstUnreadId: number
  count: number
}

export function computeUnreadDivider(
  snapshot: UnreadSnapshot | null | undefined,
  messages: Array<{ id: number; sender_id?: number | null; is_deleted?: boolean }>,
  myId: number | null | undefined,
  hasMoreOlder: boolean,
): UnreadDivider | null {
  if (!snapshot || !(snapshot.count > 0)) return null
  const cursor = snapshot.lastReadMessageId ?? 0
  const loaded = (messages || []).filter((m) => m && m.id > 0)
  if (loaded.length === 0) return null
  if (hasMoreOlder) {
    // Cursor inside the window => everything after it is loaded, so the
    // first unread below is truly first. Cursor before the window (or
    // never read) => unloaded older messages may also be unread.
    const cursorInWindow = loaded.some((m) => m.id <= cursor)
    if (!cursorInWindow) return null
  }
  const first = loaded.find(
    (m) => m.id > cursor && m.sender_id !== myId && !m.is_deleted,
  )
  if (!first) return null
  return { firstUnreadId: first.id, count: snapshot.count }
}

export function unreadDividerLabel(count: number): string {
  return count === 1 ? '1 unread message' : `${count} unread messages`
}
