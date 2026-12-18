/**
 * Collapse consecutive deleted messages in the chronological chat flow
 * into one subtle placeholder, so a run of deletions does not clutter
 * history with repeated "Message deleted" bubbles.
 *
 * Rules (kept conservative):
 * - Only runs of 2+ adjacent deleted messages collapse; a single deleted
 *   message keeps its normal bubble.
 * - Polls/events/system rows interleaved by timestamp do not break a
 *   run; they are emitted after the collapsed pill.
 * - Deleted rows are recognised by flag OR placeholder content.
 * - A calendar-day change breaks a run, so date separators stay correct.
 * - Order and keys of all other items are preserved. The collapsed item
 *   carries the first message's timestamp/id for date separation and
 *   jump-to-message anchoring.
 */
export type FlowItem = {
  kind: string
  key: string
  created_at?: string | null
  msg?: any
  poll?: any
  event?: any
  deletedCount?: number
}

function sameDay(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return a === b
  return new Date(a).toDateString() === new Date(b).toDateString()
}

function isDeletedMsg(item: FlowItem): boolean {
  if (item.kind !== 'msg' || !item.msg) return false
  if (item.msg.is_deleted) return true
  // Older deleted rows can arrive with the placeholder content already
  // substituted but the flag missing/false (legacy data, other
  // serializers). The bubble renders them as "Message deleted" either
  // way, so collapsing must recognise them too.
  return typeof item.msg.content === 'string' && item.msg.content.trim() === 'Message deleted'
}

function isMinorSeparator(item: FlowItem): boolean {
  // Items that can sit between deleted messages in the sorted flow
  // without being a visible message of their own: polls/events are
  // interleaved by timestamp, and system/call rows render as small
  // notices. They must not stop a deleted run from collapsing; they
  // are emitted right after the collapsed pill, preserving order.
  if (item.kind === 'poll' || item.kind === 'event') return true
  const t = item.msg?.message_type
  return item.kind === 'msg' && (t === 'system' || t === 'call')
}

export function collapseDeletedRuns(items: FlowItem[]): FlowItem[] {
  const out: FlowItem[] = []
  let i = 0
  while (i < items.length) {
    const item = items[i]
    if (!isDeletedMsg(item)) {
      out.push(item)
      i += 1
      continue
    }
    // Gather the run on the same calendar day, stepping over minor
    // separators (polls/events/system rows interleaved by timestamp).
    // Sender changes do not break a run.
    const run: FlowItem[] = [item]
    const separators: FlowItem[] = []
    let j = i + 1
    while (j < items.length) {
      const next = items[j]
      if (isDeletedMsg(next) && sameDay(run[run.length - 1].created_at, next.created_at)) {
        run.push(next)
        j += 1
        continue
      }
      if (isMinorSeparator(next)) {
        // Only step over a separator if another deleted message on the
        // same day follows it; otherwise the run ends before it.
        let k = j
        while (k < items.length && isMinorSeparator(items[k])) k += 1
        if (
          k < items.length &&
          isDeletedMsg(items[k]) &&
          sameDay(run[run.length - 1].created_at, items[k].created_at)
        ) {
          separators.push(...items.slice(j, k))
          j = k
          continue
        }
      }
      break
    }
    if (run.length === 1) {
      out.push(item)
      i = i + 1
    } else {
      const first = run[0]
      const last = run[run.length - 1]
      out.push({
        kind: 'deleted',
        key: `deleted-${first.msg?.id ?? first.key}-${last.msg?.id ?? last.key}`,
        created_at: first.created_at,
        msg: first.msg,
        deletedCount: run.length,
      })
      out.push(...separators)
      i = j
    }
  }
  return out
}
