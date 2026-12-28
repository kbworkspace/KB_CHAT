import { memo, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { AnchoredMenu } from './AnchoredMenu'
import { Conversation } from '../types'
import { formatTime, initials } from '../utils/format'
import { prettyPreview } from '../utils/messageEffects'
import { Users, Pin, BellOff, Archive, Check, CheckCheck, MessageSquare, Lock, MoreVertical, Bell } from 'lucide-react'
import { useSettingsStore } from '../store/settings'
import { convApi, extendedApi } from '../services/api'
import { useLongPress } from '../hooks/useDismiss'
import { useLockStore } from '../store/lock'
import { LockScreen } from './LockScreen'
import { useDisplayTitle } from '../utils/nicknames'
import { hapticTick, pullRefreshDecision, rowSwipeDecision, staggerDelayMs, ROW_REVEAL_LEFT, ROW_REVEAL_RIGHT } from '../utils/motion'
import { useToastStore } from '../store/toast'

/**
 * Render paging for the sidebar list. The store deliberately keeps the
 * FULL conversation array (client-side search in ChatSidebar, the total
 * unread badge in ChatPage, ContactsPanel/NotificationPanel aggregates,
 * share-contact picker and jumpToMessageId's unlisted-conversation
 * fallback all consume it), so the backend `?limit` window must NOT cap
 * the default fetch — that would silently break those consumers. Instead
 * only the rendered DOM rows are windowed here: first page by default,
 * "Show more" reveals the next page, and the active conversation always
 * stays inside the window (deep link / message jump to an old chat).
 */
export const CONVERSATION_PAGE_SIZE = 50

const avatarGradients = [
  'linear-gradient(135deg, #6366f1, #8b5cf6)',
  'linear-gradient(135deg, #ec4899, #8b5cf6)',
  'linear-gradient(135deg, #06b6d4, #3b82f6)',
  'linear-gradient(135deg, #f43f5e, #ec4899)',
  'linear-gradient(135deg, #f59e0b, #ef4444)',
  'linear-gradient(135deg, #10b981, #06b6d4)',
]

function getAvatarGradient(id: number) {
  return avatarGradients[id % avatarGradients.length]
}

function ConversationItemInner({ conv, active, onClick, isTyping, currentUserId, onPin, onMute, onArchive }: {
  conv: Conversation, active: boolean, onClick: () => void, isTyping?: boolean, currentUserId?: number, onPin?: (id: number) => void, onMute?: (id: number) => void, onArchive?: (id: number) => void
}) {
  const isGroup = conv.is_group
  const title = useDisplayTitle(conv.id, conv.title)
  const avatar = conv.avatar_url
  const last = conv.last_message
  const hasUnread = conv.unread_count > 0
  const isPinned = (conv as any).is_pinned
  const isMuted = (conv as any).is_muted
  const isArchived = (conv as any).is_archived
  const isOwnLast = last?.sender_id === currentUserId
  const showTypingIndicators = useSettingsStore(s => s.typing_indicators)
  const typing = isTyping && showTypingIndicators

  return (
    <div
      className={`conv-item ${active ? 'active' : ''}`}
      onClick={onClick}
      role="button"
      tabIndex={0}
      aria-current={active ? 'true' : undefined}
      aria-label={`${title}${isGroup ? ', group' : ''}${hasUnread ? `, ${conv.unread_count} unread` : ''}${isMuted ? ', muted' : ''}${isPinned ? ', pinned' : ''}`}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick() } }}
    >
      <div className={`conv-avatar ${!isGroup && (conv.members || []).some(m => m.user_id !== currentUserId && m.is_online) ? 'online' : !isGroup && (conv.members || []).some(m => m.user_id !== currentUserId) ? 'offline' : ''}`}
        style={{ background: avatar ? 'none' : getAvatarGradient(conv.id), boxShadow: '0 1px 5px rgba(0,0,0,0.24), 0 0 0 1px var(--hairline)' }}>
        {avatar ? (
          <img src={avatar} alt="" loading="lazy" decoding="async" className="w-full h-full object-cover rounded-[16px]" />
        ) : isGroup && (conv as any).icon ? (
          <span className="text-lg" aria-hidden="true">{(conv as any).icon}</span>
        ) : isGroup ? (
          <Users className="w-5 h-5 text-white" />
        ) : (
          <span className="text-sm font-bold text-white">{initials(title)}</span>
        )}
      </div>
      <div className="conv-content">
        <div className="conv-top-row">
          <span className="conv-name">
            {title}
            {isGroup && <span className="ml-1.5 align-middle text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">Group</span>}
            {isMuted && <BellOff className="w-3 h-3 opacity-40 inline ml-1" />}
            {isPinned && <Pin className="w-3 h-3 opacity-40 inline ml-1" />}
          </span>
          <span className="conv-time">
            {isOwnLast && last && <CheckCheck className="w-3.5 h-3.5 inline mr-0.5 text-accent-primary" />}
            {last ? formatTime(last.created_at) : ''}
          </span>
        </div>
        <div className="conv-bottom-row">
          <span className={`conv-preview ${typing ? 'conv-typing' : ''}`}>
            {typing ? 'typing...' : last ? (isGroup && !isOwnLast && last.sender_username ? `${last.sender_username}: ` : '') + ((prettyPreview(last.content) || '').replace('help with KB-CHAT', 'help with Kronizen').replace('help with Kryzen', 'help with Kronizen').slice(0, 45) || '📎 Attachment') : isGroup ? `${(conv.members || []).length} members` : 'Start conversation'}
          </span>
          {hasUnread && (
            <span key={conv.unread_count} className={`conv-unread phase15-badge-pop ${isMuted ? 'opacity-60' : ''}`}>
              {conv.unread_count > 99 ? '99+' : conv.unread_count}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

// Row-level memo: callbacks (onClick/onPin/...) are inline per render, but
// they only forward stable store actions + the row id, so rendering is
// decided by data props alone. Unchanged rows skip rerenders when a message
// lands in a different conversation or presence ticks elsewhere.
export const ConversationItem = memo(ConversationItemInner, (prev, next) =>
  prev.conv === next.conv &&
  prev.active === next.active &&
  prev.isTyping === next.isTyping &&
  prev.currentUserId === next.currentUserId
)

/**
 * Per-row actions menu (PE-1E). Only exposes actions the app supports:
 * pin, mute, archive — all plumbed through existing handlers. Nothing
 * destructive lives here, so no confirmation is needed.
 */
function RowMenu({ conv, triggerRef, rowRef, autoFocusFirst, onPin, onArchive, onChanged, onClose }: {
  conv: any
  triggerRef: RefObject<HTMLElement | null>
  rowRef?: RefObject<HTMLElement | null>
  autoFocusFirst?: boolean
  onPin?: (id: number) => void
  onArchive?: (id: number) => void
  onChanged?: () => void
  onClose: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const muted = !!conv.is_muted
  const pinned = !!conv.is_pinned
  // AnchoredMenu owns positioning (portal + fixed, viewport-capped) and
  // dismissal: capture-phase topmost Escape closes this menu on the first
  // press wherever focus is, returning visible focus to the row's Actions
  // button. The old bubble-phase listener let the shell eat the first
  // Escape, so the menu only closed on the second press.
  const run = async (key: string, fn: () => void | Promise<any>) => {
    setBusy(key)
    setErr(null)
    try {
      await fn()
      onChanged?.()
      onClose()
    } catch {
      setErr('Action failed — try again')
    } finally {
      setBusy(null)
    }
  }
  const itemCls = 'w-full text-left px-3 py-2.5 hover:bg-muted flex items-center gap-2.5 text-sm min-h-[44px] disabled:opacity-50'
  return (
    <AnchoredMenu
      open
      anchorRef={triggerRef}
      boundsRef={rowRef}
      onClose={onClose}
      ariaLabel="Conversation actions"
      menuWidth={192}
      preferredHeight={156}
      autoFocusFirst={autoFocusFirst}
    >
      <button role="menuitem" disabled={!!busy} onClick={() => run('pin', () => onPin?.(conv.id))} className={itemCls}>
        <Pin className="w-4 h-4 text-muted-foreground" /> {busy === 'pin' ? 'Working…' : pinned ? 'Unpin' : 'Pin'}
      </button>
      <button role="menuitem" disabled={!!busy} onClick={() => run('mute', () => extendedApi.mute(conv.id, !muted))} className={itemCls}>
        {muted ? <Bell className="w-4 h-4 text-muted-foreground" /> : <BellOff className="w-4 h-4 text-muted-foreground" />}
        {busy === 'mute' ? 'Working…' : muted ? 'Unmute' : 'Mute'}
      </button>
      <button role="menuitem" disabled={!!busy} onClick={() => run('archive', () => onArchive?.(conv.id))} className={itemCls}>
        <Archive className="w-4 h-4 text-muted-foreground" /> {busy === 'archive' ? 'Working…' : 'Archive'}
      </button>
      {err && <p role="alert" className="px-3 py-1.5 text-xs text-destructive">{err}</p>}
    </AnchoredMenu>
  )
}

/**
 * Phase 15 swipe row: swipe right reveals Pin/Mute, swipe left reveals
 * Archive. A full swipe never fires an action — the revealed button must
 * be tapped — and every action offers Undo in a toast. Long-press and
 * the visible Actions button open the same menu as before (the
 * non-gesture alternative with identical actions).
 */
function SwipeRow({ conv, index, outerRef, onLongPress, onPin, onArchive, onChanged, children }: {
  conv: any
  index: number
  outerRef?: (el: HTMLDivElement | null) => void
  onLongPress: () => void
  onPin?: (id: number) => void
  onArchive?: (id: number) => void
  onChanged?: () => void
  children: ReactNode
}) {
  const toast = useToastStore((s) => s.push)
  const { handlers: longPress } = useLongPress({ onLongPress })
  const [offset, setOffset] = useState(0)
  const [settling, setSettling] = useState(false)
  const startRef = useRef<{ x: number; y: number; t: number; open: number } | null>(null)
  const swipedRef = useRef(false)
  const busyRef = useRef(false)
  const muted = !!conv.is_muted
  const pinned = !!conv.is_pinned
  const title = conv.title || 'conversation'

  const close = () => { setSettling(true); setOffset(0) }
  const run = async (fn: () => void | Promise<any>, message: string, undo: () => void | Promise<any>) => {
    if (busyRef.current) return
    busyRef.current = true
    close()
    try {
      await fn()
      hapticTick(12)
      toast(message, 'success', { label: 'Undo', run: () => { void undo() } })
    } catch {
      toast('Action failed — try again', 'error')
    } finally {
      busyRef.current = false
    }
  }
  const doPin = () => run(
    () => onPin?.(conv.id),
    pinned ? `Unpinned ${title}` : `Pinned ${title}`,
    () => onPin?.(conv.id),
  )
  const doMute = () => run(
    async () => { await extendedApi.mute(conv.id, !muted); onChanged?.() },
    muted ? `Unmuted ${title}` : `Muted ${title}`,
    async () => { await extendedApi.mute(conv.id, muted); onChanged?.() },
  )
  const doArchive = () => run(
    async () => { if (onArchive) await onArchive(conv.id); else { await convApi.archive(conv.id, true); onChanged?.() } },
    `Archived ${title}`,
    async () => { await convApi.archive(conv.id, false); onChanged?.() },
  )

  const revealBtn = 'flex flex-col items-center justify-center gap-1 text-[11px] font-semibold text-white min-h-[44px]'
  return (
    <div
      ref={outerRef}
      className="relative group overflow-hidden phase15-row-enter phase151-row"
      style={{ animationDelay: `${staggerDelayMs(index)}ms` }}
    >
      {/* Hidden reveal actions must never intercept a press meant for the
          row or its Actions button (Phase 15.2): only the revealed side
          is hit-testable, the covered side is pointer-events-none. */}
      <div className="absolute inset-y-0 left-0 flex" style={{ width: ROW_REVEAL_LEFT, pointerEvents: offset > 0 ? 'auto' : 'none' }} aria-hidden={offset <= 0}>
        <button type="button" tabIndex={offset > 0 ? 0 : -1} onClick={doPin} aria-label={`${pinned ? 'Unpin' : 'Pin'} ${title}`} className={`${revealBtn} flex-1 bg-[#2563eb]`}>
          <Pin className="w-4 h-4" aria-hidden="true" />{pinned ? 'Unpin' : 'Pin'}
        </button>
        <button type="button" tabIndex={offset > 0 ? 0 : -1} onClick={doMute} aria-label={`${muted ? 'Unmute' : 'Mute'} ${title}`} className={`${revealBtn} flex-1 bg-[#7c3aed]`}>
          {muted ? <Bell className="w-4 h-4" aria-hidden="true" /> : <BellOff className="w-4 h-4" aria-hidden="true" />}{muted ? 'Unmute' : 'Mute'}
        </button>
      </div>
      <div className="absolute inset-y-0 right-0 flex" style={{ width: ROW_REVEAL_RIGHT, pointerEvents: offset < 0 ? 'auto' : 'none' }} aria-hidden={offset >= 0}>
        <button type="button" tabIndex={offset < 0 ? 0 : -1} onClick={doArchive} aria-label={`Archive ${title}`} className={`${revealBtn} flex-1 bg-[#475569]`}>
          <Archive className="w-4 h-4" aria-hidden="true" />Archive
        </button>
      </div>
      <div
        className="relative bg-[var(--bg-primary,#0b0b10)]"
        style={{
          transform: offset ? `translateX(${offset}px)` : undefined,
          transition: settling ? 'transform 240ms cubic-bezier(0.22,1.18,0.36,1)' : undefined,
          touchAction: 'pan-y',
        }}
        onPointerDown={(e) => {
          // Buttons (Actions, revealed Pin/Mute/Archive) own their press:
          // arming long-press/swipe here could swallow their click.
          if ((e.target as HTMLElement).closest('button')) return
          longPress.onPointerDown(e)
          if (e.pointerType === 'mouse' && e.button !== 0) return
          startRef.current = { x: e.clientX, y: e.clientY, t: performance.now(), open: offset }
          swipedRef.current = false
          setSettling(false)
        }}
        onPointerMove={(e) => {
          longPress.onPointerMove(e)
          const st = startRef.current
          if (!st) return
          const d = rowSwipeDecision(e.clientX - st.x, e.clientY - st.y, performance.now() - st.t, st.open)
          if (d.horizontal) {
            swipedRef.current = true
            setOffset(d.offset)
          }
        }}
        onPointerUp={(e) => {
          longPress.onPointerUp()
          const st = startRef.current
          startRef.current = null
          if (!st) return
          const d = rowSwipeDecision(e.clientX - st.x, e.clientY - st.y, performance.now() - st.t, st.open)
          setSettling(true)
          setOffset(d.snap)
          if (d.snap !== 0 && d.snap !== st.open) hapticTick(8)
        }}
        onPointerCancel={() => { longPress.onPointerCancel(); startRef.current = null; close() }}
        onPointerLeave={() => { longPress.onPointerLeave() }}
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest('button[aria-haspopup="menu"]')) return
          longPress.onClickCapture(e)
          if (swipedRef.current || offset !== 0) {
            // A swipe (or tap on an open row) must not also open the chat.
            if (!(e.target as HTMLElement).closest('button[aria-haspopup="menu"]')) {
              e.stopPropagation()
              e.preventDefault()
              if (offset !== 0 && !swipedRef.current) close()
            }
            swipedRef.current = false
          }
        }}
        onContextMenu={longPress.onContextMenu}
      >
        {children}
      </div>
    </div>
  )
}

export function ConversationList({ conversations, activeId, onSelect, search, onSearch, typingMap, currentUserId, onPin, onArchive, onMute, loading, onChanged, onRefresh, emptyHint }: {
  conversations: Conversation[], activeId: number | null, onSelect: (id: number) => void, search: string, onSearch: (v: string) => void, typingMap?: Record<number, Set<number>>, currentUserId?: number, onPin?: (id: number) => void, onArchive?: (id: number) => void, onMute?: (id: number) => void, loading?: boolean, onChanged?: () => void, onRefresh?: () => void | Promise<any>, emptyHint?: { title: string; text: string; actionLabel?: string; onAction?: () => void }
}) {
  const lockedIds = useLockStore((s) => s.lockedIds)
  const chatsRevealed = useLockStore((s) => s.chatsRevealed)
  const unlocked = useLockStore((s) => s.unlocked)
  const setChatsRevealed = useLockStore((s) => s.setChatsRevealed)
  const [lockPrompt, setLockPrompt] = useState(false)
  // PIN verified while the prompt is open -> reveal locked chats for this session.
  useEffect(() => {
    if (lockPrompt && unlocked) {
      setChatsRevealed(true)
      setLockPrompt(false)
    }
  }, [lockPrompt, unlocked, setChatsRevealed])
  const [archived, setArchived] = useState<any[]>([])
  const [showArchived, setShowArchived] = useState(false)
  const [menuFor, setMenuFor] = useState<number | null>(null)
  const [menuFromKeyboard, setMenuFromKeyboard] = useState(false)
  const actionBtnRefs = useRef(new Map<number, HTMLButtonElement>())
  const rowRefs = useRef(new Map<number, HTMLDivElement>())
  // Phase 15.2: a duplicated click for the same press (native shell /
  // automation double-dispatch) must not toggle the menu straight back
  // closed, which read live as "first click did nothing". One toggle
  // per row per 250ms; backdrop/Escape/items still close instantly.
  const lastToggleRef = useRef<{ id: number; at: number } | null>(null)
  const toggleMenu = (id: number, fromKeyboard: boolean) => {
    const now = Date.now()
    const last = lastToggleRef.current
    if (last && last.id === id && now - last.at < 250) return
    lastToggleRef.current = { id, at: now }
    setMenuFromKeyboard(fromKeyboard)
    setMenuFor((prev) => (prev === id ? null : id))
  }
  const [requestedCount, setRequestedCount] = useState(CONVERSATION_PAGE_SIZE)
  // A new search term is a new result set: restart at the first page
  // instead of carrying a previously-expanded window into it.
  useEffect(() => {
    setRequestedCount(CONVERSATION_PAGE_SIZE)
  }, [search])
  const loadArchived = () => {
    convApi
      .list(undefined, { include_archived: true })
      .then((r: any) => {
        if (r?.success) setArchived((r.data || []).filter((c: any) => c.is_archived))
      })
      .catch(() => {})
  }
  useEffect(() => {
    loadArchived()
  }, [])
  const unarchive = (id: number) => {
    convApi
      .archive(id, false)
      .then(() => {
        loadArchived()
        onChanged?.()
      })
      .catch(() => {})
  }
  const openArchived = () => {
    loadArchived()
    setShowArchived(true)
  }
  const hiddenLocked = chatsRevealed ? [] : conversations.filter((c) => lockedIds.includes(c.id))
  const visible = chatsRevealed ? conversations : conversations.filter((c) => !lockedIds.includes(c.id))
  const hiddenUnread = hiddenLocked.reduce((n, c) => n + (c.unread_count || 0), 0)
  // Render window over the FULL visible list (locked chats already
  // excluded above, so the page counts unlocked rows only). The active
  // row extends the window to include itself, preserving order.
  const activeIdx = activeId != null ? visible.findIndex((c) => c.id === activeId) : -1
  const windowCount = Math.max(requestedCount, activeIdx >= 0 ? activeIdx + 1 : 0)
  const windowed = visible.slice(0, windowCount)
  const remaining = visible.length - windowed.length
  // Never carry a stale open-menu id for a row that left the list
  // (archived/filtered): the next Actions press must start from closed.
  useEffect(() => {
    if (menuFor != null && !visible.some((c) => c.id === menuFor)) setMenuFor(null)
  }, [menuFor, visible])
  // Phase 15 pull-to-refresh: real reload of the conversation list.
  // Alternative: the visible Refresh chats button above the list (and
  // reconnect). Only from scrollTop 0 so list scrolling is untouched.
  const listRef = useRef<HTMLDivElement | null>(null)
  const pullStart = useRef<{ x: number; y: number; t: number } | null>(null)
  const [pullOffset, setPullOffset] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const doRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    hapticTick(10)
    try { await (onRefresh ? onRefresh() : onChanged?.()) } catch {}
    setRefreshing(false)
    setPullOffset(0)
  }
  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden">
      <div
        ref={listRef}
        className="conv-list flex-1 overflow-y-auto overflow-x-hidden min-h-0"
        onPointerDown={(e) => {
          if (e.pointerType !== 'touch') return
          if ((listRef.current?.scrollTop ?? 0) > 0) return
          pullStart.current = { x: e.clientX, y: e.clientY, t: performance.now() }
        }}
        onPointerMove={(e) => {
          const st = pullStart.current
          if (!st || refreshing) return
          const d = pullRefreshDecision(e.clientY - st.y, e.clientX - st.x, performance.now() - st.t)
          setPullOffset(d.offset)
        }}
        onPointerUp={(e) => {
          const st = pullStart.current
          pullStart.current = null
          if (!st) return
          const d = pullRefreshDecision(e.clientY - st.y, e.clientX - st.x, performance.now() - st.t)
          if (d.commit) void doRefresh()
          else setPullOffset(0)
        }}
        onPointerCancel={() => { pullStart.current = null; if (!refreshing) setPullOffset(0) }}
      >
        {(pullOffset > 0 || refreshing) && (
          <div className="phase15-pull-indicator" role="status" aria-label={refreshing ? 'Refreshing conversations' : 'Pull to refresh conversations'} style={{ height: refreshing ? 44 : pullOffset }}>
            <span className={`phase15-pull-spinner ${refreshing ? 'spinning' : ''}`} style={{ transform: `rotate(${Math.min(1, pullOffset / 72) * 270}deg)` }} aria-hidden="true" />
          </div>
        )}
        {lockPrompt && (
          <div className="fixed inset-0 z-[90]">
            <LockScreen />
          </div>
        )}
        {showArchived ? (
          <>
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-border sticky top-0 bg-card z-10">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Archive className="w-4 h-4 text-muted-foreground" aria-hidden="true" /> Archived
              </h2>
              <button onClick={() => setShowArchived(false)} className="text-sm text-primary font-semibold px-3 min-h-[44px] flex items-center rounded-lg">
                Done
              </button>
            </div>
            {archived.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-8">No archived chats</p>
            ) : (
              archived.map((c) => (
                <div key={c.id} className="flex items-center gap-1 pr-2">
                  <div className="flex-1 min-w-0">
                    <ConversationItem
                      conv={c}
                      active={c.id === activeId}
                      onClick={() => onSelect(c.id)}
                      isTyping={!!typingMap?.[c.id]?.size}
                      currentUserId={currentUserId}
                    />
                  </div>
                  <button
                    onClick={() => unarchive(c.id)}
                    className="text-xs px-3 min-h-[44px] rounded-lg bg-muted hover:bg-accent text-foreground shrink-0"
                    title="Unarchive chat"
                  >
                    Unarchive
                  </button>
                </div>
              ))
            )}
          </>
        ) : loading ? (
          <div className="p-4 space-y-3" role="status" aria-label="Loading conversations">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex gap-3 animate-pulse skeleton-crossfade">
                <div className="w-[52px] h-[52px] rounded-[16px] bg-elevated" />
                <div className="flex-1 space-y-2 py-1">
                  <div className="h-3.5 w-28 rounded bg-elevated" />
                  <div className="h-3 w-full rounded bg-elevated" />
                </div>
              </div>
            ))}
          </div>
        ) : visible.length === 0 && hiddenLocked.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              <MessageSquare className="w-7 h-7" />
            </div>
            <p className="empty-state-title">{emptyHint?.title || 'No conversations yet'}</p>
            <p className="empty-state-text">{emptyHint?.text || 'Search for users to start chatting'}</p>
            {emptyHint?.actionLabel && emptyHint?.onAction && (
              <button onClick={emptyHint.onAction} className="mt-3 px-4 py-2.5 rounded-xl btn-primary text-sm font-bold min-h-[44px]">
                {emptyHint.actionLabel}
              </button>
            )}
          </div>
        ) : (
          <>
            {archived.length > 0 && (
              <button
                onClick={openArchived}
                className="w-full flex items-center gap-3 px-4 py-2.5 min-h-[48px] hover:bg-muted transition-colors text-left border-b border-border/50"
              >
                <span className="w-8 h-8 rounded-full bg-muted flex items-center justify-center shrink-0">
                  <Archive className="w-4 h-4 text-muted-foreground" />
                </span>
                <span className="flex-1 text-sm font-medium">Archived</span>
                <span className="text-xs text-muted-foreground">{archived.length}</span>
              </button>
            )}
            {windowed.map((c, rowIndex) => (
              <SwipeRow key={c.id} conv={c} index={rowIndex} outerRef={(el) => { if (el) rowRefs.current.set(c.id, el); else rowRefs.current.delete(c.id) }} onLongPress={() => { setMenuFromKeyboard(false); setMenuFor(c.id) }} onPin={onPin} onArchive={onArchive} onChanged={onChanged}>
                <ConversationItem
                  conv={c}
                  active={c.id === activeId}
                  onClick={() => onSelect(c.id)}
                  isTyping={!!typingMap?.[c.id]?.size}
                  currentUserId={currentUserId}
                  onPin={onPin}
                  onMute={onMute}
                  onArchive={onArchive}
                />
                <button
                  type="button"
                  ref={(el) => { if (el) actionBtnRefs.current.set(c.id, el); else actionBtnRefs.current.delete(c.id) }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); e.preventDefault(); toggleMenu(c.id, e.detail === 0) }}
                  aria-label={`Actions for ${c.title || 'conversation'}`}
                  aria-haspopup="menu"
                  aria-expanded={menuFor === c.id}
                  className="conv-actions-btn absolute z-10 pointer-events-auto touch-manipulation right-1.5 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full flex items-center justify-center text-muted-foreground hover:bg-muted hover:text-foreground transition"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>
                {menuFor === c.id && (
                  <RowMenu
                    conv={c}
                    triggerRef={{ current: actionBtnRefs.current.get(c.id) ?? null }}
                    rowRef={{ current: rowRefs.current.get(c.id) ?? null }}
                    autoFocusFirst={menuFromKeyboard}
                    onPin={onPin}
                    onArchive={onArchive}
                    onChanged={onChanged}
                    onClose={() => setMenuFor(null)}
                  />
                )}
              </SwipeRow>
            ))}
            {remaining > 0 && (
              <button
                onClick={() => setRequestedCount((n) => n + CONVERSATION_PAGE_SIZE)}
                aria-label={`Show more conversations, ${remaining} remaining`}
                className="w-full py-3 text-sm text-secondary hover:bg-elevated transition-colors min-h-[44px]"
              >
                Show more chats ({remaining} remaining)
              </button>
            )}
            {hiddenLocked.length > 0 && (
              <button
                onClick={() => setLockPrompt(true)}
                className="w-full min-h-[64px] flex items-center gap-3 px-4 py-3 hover:bg-muted transition-colors text-left"
              >
                <span className="w-[52px] h-[52px] rounded-[16px] bg-muted flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5 text-muted-foreground" />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium">Locked chats</span>
                  <span className="block text-xs text-muted-foreground">
                    {hiddenLocked.length} hidden{hiddenUnread > 0 ? ` • ${hiddenUnread} unread` : ''} — tap to unlock
                  </span>
                </span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
