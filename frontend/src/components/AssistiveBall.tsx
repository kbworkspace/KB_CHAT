import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { MessageSquarePlus, Plus, Users } from 'lucide-react'
import { BrandLogo } from './BrandLogo'
import './phase32-ball.css'

/**
 * Phase 32: WhatsApp-style assistive ball for the chat home.
 *
 * One floating ball (bottom-right of the conversation-list column)
 * replaces the old header "New Chat" icon and the overflow-menu
 * "New group" entry. Expanding it reveals labelled actions stacked
 * above the ball: Kron Agent (origami-bird BrandLogo), New group and
 * New chat (closest to the ball, the primary action).
 *
 * Placement/hiding is the host's job: ChatSidebar renders this inside
 * the list column, so on mobile it unmounts with the list when a
 * conversation opens (WhatsApp behaviour — it can never cover the
 * composer or send button), and on desktop it stays inside the
 * sidebar column instead of floating over the chat area.
 *
 * The ball owns no flows: every action calls the host's existing
 * handler (new-chat user search, new-group form, AgentPanel).
 */
export function AssistiveBall({
  onNewChat,
  onNewGroup,
  onKronAgent,
}: {
  onNewChat: () => void
  onNewGroup: () => void
  /** Opens the existing Kronizen AI agent panel. Omit to hide the action. */
  onKronAgent?: () => void
}) {
  const [open, setOpen] = useState(false)
  const ballRef = useRef<HTMLButtonElement | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const menuId = useId().replace(/:/g, '')

  const actions = [
    ...(onKronAgent
      ? [{
          id: 'kron-agent',
          label: 'Kron Agent',
          hint: 'Ask Kronizen AI',
          icon: (
            <span className="phase32-ball-action-icon phase32-ball-action-icon-kron" aria-hidden="true">
              <BrandLogo size={48} />
            </span>
          ),
          run: onKronAgent,
        }]
      : []),
    {
      id: 'new-group',
      label: 'New group',
      hint: 'Bring people together',
      icon: (
        <span className="phase32-ball-action-icon" aria-hidden="true">
          <Users className="w-5 h-5" />
        </span>
      ),
      run: onNewGroup,
    },
    {
      id: 'new-chat',
      label: 'New chat',
      hint: 'Message someone new',
      icon: (
        <span className="phase32-ball-action-icon" aria-hidden="true">
          <MessageSquarePlus className="w-5 h-5" />
        </span>
      ),
      run: onNewChat,
    },
  ]
  // Primary action (New chat) sits closest to the ball and takes focus
  // when the ball expands.
  const primaryIndex = actions.length - 1

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false)
    if (returnFocus) ballRef.current?.focus()
  }, [])

  const focusItem = useCallback((index: number) => {
    const items = itemRefs.current.filter(Boolean) as HTMLButtonElement[]
    if (!items.length) return
    const next = ((index % items.length) + items.length) % items.length
    items[next]?.focus()
  }, [])

  // Move focus into the menu on expand so keyboard/AT users land on the
  // primary action; Escape/backdrop hand focus back to the ball.
  useEffect(() => {
    if (open) focusItem(primaryIndex)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Escape closes ONLY the ball. Capture phase + stopPropagation keeps
  // ChatPage's window Escape handler (closeTopMost: panels, back to
  // list) from also firing for the same keypress.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close(true)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, close])

  const runAction = (run: () => void) => {
    // Close first (no focus return — the handler opens its own surface,
    // which owns focus from here), then fire the existing handler.
    setOpen(false)
    run()
  }

  const onMenuKeyDown = (e: React.KeyboardEvent) => {
    const current = itemRefs.current.findIndex((el) => el === document.activeElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); focusItem(current + 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusItem(current - 1) }
    else if (e.key === 'Home') { e.preventDefault(); focusItem(0) }
    else if (e.key === 'End') { e.preventDefault(); focusItem(actions.length - 1) }
    // Tab is left natural: it walks the actions, then focusout below
    // collapses the ball once focus leaves it entirely (onBlur).
  }

  const onBallKeyDown = (e: React.KeyboardEvent) => {
    if (open) return
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
    }
  }

  return (
    <>
      {open && (
        <div
          className="phase32-ball-scrim"
          aria-hidden="true"
          data-testid="assistive-ball-scrim"
          onClick={() => close(true)}
        />
      )}
      <div
        className={`phase32-ball-wrap${open ? ' is-open' : ''}`}
        // React onBlur bubbles like focusout: collapse once focus
        // leaves the ball + menu entirely (natural Tab exit).
        onBlur={(e) => {
          if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setOpen(false)
          }
        }}
      >
        {open && (
          <div
            id={menuId}
            role="menu"
            aria-label="New chat, new group or Kron Agent"
            className="phase32-ball-menu"
            onKeyDown={onMenuKeyDown}
          >
            {actions.map((action, i) => (
              <button
                key={action.id}
                ref={(el) => { itemRefs.current[i] = el }}
                type="button"
                role="menuitem"
                data-action={action.id}
                className="phase32-ball-action"
                style={{ '--phase32-i': actions.length - 1 - i } as React.CSSProperties}
                onClick={() => runAction(action.run)}
              >
                <span className="phase32-ball-action-text">
                  <span className="phase32-ball-action-label">{action.label}</span>
                  <span className="phase32-ball-action-hint">{action.hint}</span>
                </span>
                {action.icon}
              </button>
            ))}
          </div>
        )}
        <button
          ref={ballRef}
          type="button"
          className="phase32-ball"
          aria-label={open ? 'Close new chat menu' : 'New chat, new group or Kron Agent'}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={menuId}
          title="New chat · New group · Kron Agent"
          onClick={() => (open ? close(false) : setOpen(true))}
          onKeyDown={onBallKeyDown}
        >
          <Plus className="phase32-ball-plus" aria-hidden="true" />
        </button>
      </div>
    </>
  )
}
