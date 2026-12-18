/**
 * Collapse consecutive deleted messages in the chronological chat flow
 * into one subtle placeholder, so a run of deletions does not clutter
 * history with repeated "Message deleted" bubbles.
 *
 * Rules (kept conservative):
 * - Only runs of 2+ adjacent deleted messages collapse; a single deleted
 *   message keeps its normal bubble.
 * - Polls/events (or any non-message item) break a run.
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
  return item.kind === 'msg' && !!item.msg?.is_deleted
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
    // Gather the full adjacent run on the same calendar day.
    let j = i + 1
    while (
      j < items.length &&
      isDeletedMsg(items[j]) &&
      sameDay(items[j - 1].created_at, items[j].created_at)
    ) {
      j += 1
    }
    const count = j - i
    if (count === 1) {
      out.push(item)
    } else {
      const first = items[i]
      const last = items[j - 1]
      out.push({
        kind: 'deleted',
        key: `deleted-${first.msg?.id ?? first.key}-${last.msg?.id ?? last.key}`,
        created_at: first.created_at,
        msg: first.msg,
        deletedCount: count,
      })
    }
    i = j
  }
  return out
}
