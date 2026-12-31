import { useState, useEffect, useRef, useMemo } from 'react'
import { Search, MessageSquare, Users, Image, Phone, Settings, Bookmark, Moon, LogOut, Bell, Megaphone, Radio, Network, Sparkles, Trophy, Star } from 'lucide-react'
import { useFocusTrap } from '../hooks/useDismiss'
import { ConfirmDialog } from './ConfirmDialog'

interface Command {
  id: string
  label: string
  icon: React.ReactNode
  shortcut?: string
  action: () => void
  category: string
  // Search synonyms (e.g. "stories" finds Open Status).
  keywords?: string
}

export function CommandPalette({ open, onClose, commands }: { open: boolean, onClose: () => void, commands: Command[] }) {
  const [query, setQuery] = useState('')
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)
  /* Phase 48: Log out is confirmed (Cancel-first shared ConfirmDialog)
     instead of firing on the palette row/Enter. */
  const [logoutCmd, setLogoutCmd] = useState<Command | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef, open)

  const filtered = useMemo(() => {
    if (!query) return commands
    const q = query.toLowerCase()
    return commands.filter(c => c.label.toLowerCase().includes(q) || c.category.toLowerCase().includes(q) || (c.keywords || '').toLowerCase().includes(q))
  }, [query, commands])

  useEffect(() => { if (open) { setQuery(''); setSelectedIdx(null); setLogoutCmd(null); setTimeout(() => inputRef.current?.focus(), 50) } }, [open])
  useEffect(() => { setSelectedIdx(null) }, [query])

  const runCommand = (cmd: Command) => {
    if (cmd.id === 'logout') { setLogoutCmd(cmd); return }
    cmd.action(); onClose()
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => {
      /* While the logout confirm is up it owns the keyboard: Enter on
         its Cancel button must not re-fire the palette selection, and
         Escape closes only the confirm (its capture handler). */
      if (logoutCmd) return
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIdx(i => i === null ? 0 : Math.min(i + 1, filtered.length - 1)) }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIdx(i => i === null ? Math.max(filtered.length - 1, 0) : Math.max(i - 1, 0)) }
      if (e.key === 'Enter' && selectedIdx !== null && filtered[selectedIdx]) { runCommand(filtered[selectedIdx]) }
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, filtered, selectedIdx, onClose, logoutCmd])

  if (!open) return null

  const grouped = filtered.reduce((acc, cmd) => { (acc[cmd.category] = acc[cmd.category] || []).push(cmd); return acc }, {} as Record<string, Command[]>)

  return (
    <>
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh] px-4" onClick={onClose}>
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" />
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Command palette" className="relative w-full max-w-lg bg-card rounded-2xl shadow-2xl border overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-3 px-4 py-3 border-b">
          <Search className="w-4 h-4 text-muted-foreground shrink-0" />
          <input ref={inputRef} aria-label="Search commands" value={query} onFocus={() => setSelectedIdx(null)} onChange={e => setQuery(e.target.value)} placeholder="Type a command..." className="flex-1 min-w-0 min-h-[44px] bg-transparent outline-none text-base" />
          <kbd className="text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">ESC</kbd>
        </div>
        <div className="max-h-80 overflow-y-auto py-2">
          {Object.entries(grouped).map(([cat, cmds]) => (
            <div key={cat}>
              <p className="px-4 py-1 text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">{cat}</p>
              {cmds.map(cmd => {
                const idx = filtered.indexOf(cmd)
                return (
                  <button key={cmd.id} onClick={() => runCommand(cmd)} onMouseEnter={() => setSelectedIdx(idx)} onFocus={() => setSelectedIdx(idx)} aria-current={idx === selectedIdx ? 'true' : undefined} className={`w-full flex items-center gap-3 px-4 min-h-[44px] text-sm transition ${idx === selectedIdx ? 'bg-primary/10 text-primary font-semibold shadow-[inset_3px_0_0_var(--accent-primary)]' : 'hover:bg-muted'}`}>
                    <span className="w-5 h-5 flex items-center justify-center">{cmd.icon}</span>
                    <span className="flex-1 text-left">{cmd.label}</span>
                    {cmd.shortcut && <kbd className="text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">{cmd.shortcut}</kbd>}
                  </button>
                )
              })}
            </div>
          ))}
          {filtered.length === 0 && <p className="px-4 py-8 text-center text-sm text-muted-foreground">No commands found</p>}
        </div>
      </div>
    </div>
    {logoutCmd && (
      <ConfirmDialog
        title="Log out?"
        body="You will need to sign in again to use Kronizen on this device. Your chats stay on your account."
        confirmLabel="Log out"
        onCancel={() => setLogoutCmd(null)}
        onConfirm={() => { const cmd = logoutCmd; setLogoutCmd(null); cmd.action(); onClose() }}
      />
    )}
    </>
  )
}

export function buildCommands(actions: {
  onNewChat: () => void; onNewGroup: () => void; onNewStatus: () => void;
  onSettings: () => void; onSaved: () => void; onCalls: () => void;
  onNotifications: () => void; onToggleTheme: () => void; onLogout: () => void;
  // Main-section navigation (Phase 9.2): same handlers as the nav rail/bar.
  onOpenChats?: () => void; onOpenStatus?: () => void;
  onOpenCommunities?: () => void; onOpenChannels?: () => void; onOpenAI?: () => void;
  onLeaderboard?: () => void; onHighlights?: () => void;
}): Command[] {
  const noop = () => {}
  return [
    { id: 'new-chat', label: 'New chat', icon: <MessageSquare className="w-4 h-4" />, action: actions.onNewChat, category: 'Actions' },
    { id: 'new-group', label: 'New group', icon: <Users className="w-4 h-4" />, action: actions.onNewGroup, category: 'Actions' },
    { id: 'new-status', label: 'New status', icon: <Image className="w-4 h-4" />, action: actions.onNewStatus, category: 'Actions' },
    { id: 'open-chats', label: 'Open Chats', icon: <MessageSquare className="w-4 h-4" />, action: actions.onOpenChats || noop, category: 'Navigation', keywords: 'home conversations messages inbox' },
    { id: 'open-status', label: 'Open Status', icon: <Radio className="w-4 h-4" />, action: actions.onOpenStatus || noop, category: 'Navigation', keywords: 'stories updates moments' },
    { id: 'open-communities', label: 'Open Communities', icon: <Network className="w-4 h-4" />, action: actions.onOpenCommunities || noop, category: 'Navigation', keywords: 'community groups announcements' },
    { id: 'open-channels', label: 'Open Channels', icon: <Megaphone className="w-4 h-4" />, action: actions.onOpenChannels || noop, category: 'Navigation', keywords: 'channel broadcast follow discover' },
    { id: 'open-ai', label: 'Open AI', icon: <Sparkles className="w-4 h-4" />, action: actions.onOpenAI || noop, category: 'Navigation', keywords: 'kryzen ai assistant bot' },
    { id: 'saved', label: 'Saved messages', icon: <Bookmark className="w-4 h-4" />, shortcut: '', action: actions.onSaved, category: 'Navigation' },
    { id: 'broadcasts', label: 'Broadcast lists', icon: <Megaphone className="w-4 h-4" />, shortcut: '', action: () => window.dispatchEvent(new Event('kb:open-broadcasts')), category: 'Navigation' },
    { id: 'calls', label: 'Open Calls', icon: <Phone className="w-4 h-4" />, action: actions.onCalls, category: 'Navigation', keywords: 'call history missed voice video' },
    { id: 'leaderboard', label: 'Leaderboard', icon: <Trophy className="w-4 h-4" />, action: actions.onLeaderboard || noop, category: 'Navigation', keywords: 'trophy ranking rank top weekly monthly' },
    { id: 'highlights', label: 'Highlights', icon: <Star className="w-4 h-4" />, action: actions.onHighlights || noop, category: 'Navigation', keywords: 'star status collections saved stories' },
    { id: 'notifications', label: 'Notifications', icon: <Bell className="w-4 h-4" />, action: actions.onNotifications, category: 'Navigation' },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" />, action: actions.onSettings, category: 'Navigation' },
    { id: 'theme', label: 'Toggle theme', icon: <Moon className="w-4 h-4" />, shortcut: '', action: actions.onToggleTheme, category: 'Appearance' },
    { id: 'logout', label: 'Log out', icon: <LogOut className="w-4 h-4" />, action: actions.onLogout, category: 'Account' },
  ]
}
