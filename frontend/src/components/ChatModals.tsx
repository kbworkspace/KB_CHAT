import { lazy, Suspense } from 'react'
import { X } from 'lucide-react'
import { useToastStore } from '../store/toast'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'
import { useEffect, useRef } from 'react'
import { convApi } from '../services/api'
import { conversationMediaToViewer } from '../utils/mediaActions'

// Phase 19 (track A): heavy overlays load on first open, not with the
// ChatPage bundle. Each renders only while open (as before), so lazy()
// downloads nothing until the user actually opens it. Escape/back still
// dismiss through ChatPage's closeTopMost, which keys off the same open
// flags and therefore works even while a chunk is still loading.
const Lightbox = lazy(() => import('./Lightbox').then(m => ({ default: m.Lightbox })))
const CallModal = lazy(() => import('./CallModal').then(m => ({ default: m.CallModal })))
const StatusViewer = lazy(() => import('./StatusViewer').then(m => ({ default: m.StatusViewer })))
// buildCommands lives in the CommandPalette module; importing it statically
// would pin the whole palette in the ChatPage chunk. Instead the lazy
// wrapper receives the raw actions and builds the command list inside the
// split chunk, so nothing from CommandPalette is static here. The palette
// now mounts only while open (it previously mounted closed and returned
// null; its query/selection state already reset on every open).
const CommandPalette = lazy(() =>
  import('./CommandPalette').then(m => ({
    default: ({ onClose, actions }: { onClose: () => void; actions: any }) => (
      <m.CommandPalette open onClose={onClose} commands={m.buildCommands(actions)} />
    ),
  })),
)

/**
 * Accessible loading overlay for a modal chunk. Keeps a working Close
 * control so a slow chunk never traps the user — except for calls, where
 * `onClose` is deliberately omitted: a ringing call must not become
 * dismissible just because its UI is still loading (ChatPage likewise
 * excludes CallModal from Escape/back dismissal).
 */
function ModalFallback({ label, onClose }: { label: string; onClose?: () => void }) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" aria-label={label} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="flex flex-col items-center gap-4">
        <div className="skeleton h-24 w-56 rounded-2xl" aria-hidden="true" />
        <p className="text-sm font-medium text-white">{label}</p>
        {onClose && (
          <button onClick={onClose} aria-label="Close" className="min-w-[44px] min-h-[44px] px-4 py-2 rounded-xl bg-white/10 text-white text-sm font-medium hover:bg-white/20 transition-colors flex items-center justify-center gap-2">
            <X className="w-4 h-4" /> Close
          </button>
        )}
      </div>
    </div>
  )
}

export function ChatModals({
  lightbox, setLightbox,
  callModal, setCallModal,
  statusViewer, setStatusViewer,
  forwardMsg, setForwardMsg,
  showCommandPalette, setShowCommandPalette,
  conversations, onForward,
  onNewChat, onNewGroup, onNewStatus,
  onSettings, onSaved, onCalls, onNotifications, onOpenNav, onLeaderboard, onHighlights,
  onToggleTheme, onLogout,
  onCallAccept, onCallRejectOrEnd, onCallMissed,
  onViewerReply, onViewerReact, onViewerForward, onViewerSave, viewerIsSaved, onViewerShowInChat, onViewerDelete, onViewerAskAI, onViewerSendEdited, onViewerEditWithAI
}: any) {
  const toast = useToastStore(s => s.push)
  // Phase 37.1: widen the viewer to ALL media in the conversation
  // (paged backwards until exhausted, capped at 10 pages / 5000 items).
  const loadConversationMedia = async (conversationId: number) => {
    const pages: any[] = []
    let before: number | undefined
    for (let page = 0; page < 10; page++) {
      const res = await convApi.media(conversationId, before)
      const data = res?.data || {}
      pages.unshift(...(data.items || []))
      if (!data.has_more || !data.next_before_attachment_id) break
      before = data.next_before_attachment_id
    }
    return conversationMediaToViewer(pages)
  }
  const openNav = (tab: string) => {
    onOpenNav?.(tab)
    if (tab === 'ai') return // routes to /ai; focus belongs to that page
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-nav-tab="${tab}"]`)?.focus({ preventScroll: true })
    })
  }
  const closeForward = () => setForwardMsg(null)
  // Non-destructive picker: backdrop + Escape dismiss like other overlays.
  const forwardRef = useRef<HTMLDivElement>(null)
  useEscapeKey(closeForward, !!forwardMsg)
  useFocusTrap(forwardRef, !!forwardMsg)
  useEffect(() => {
    if (!forwardMsg) return
    document.body.classList.add('modal-open')
    return () => document.body.classList.remove('modal-open')
  }, [forwardMsg])

  return (
    <>
      {lightbox && (
        <Suspense fallback={<ModalFallback label="Loading image…" onClose={() => setLightbox(null)} />}>
          <Lightbox
            images={lightbox.images}
            startIndex={lightbox.idx}
            onClose={() => setLightbox(null)}
            onReply={onViewerReply}
            onReact={onViewerReact}
            onForward={onViewerForward}
            onSave={onViewerSave}
            isSaved={viewerIsSaved}
            onShowInChat={onViewerShowInChat}
            onDelete={onViewerDelete}
            onAskAI={onViewerAskAI}
            onSendEdited={onViewerSendEdited}
            onEditWithAI={onViewerEditWithAI}
            onLoadConversationMedia={loadConversationMedia}
          />
        </Suspense>
      )}
      {callModal?.open && (
        <Suspense fallback={<ModalFallback label={callModal.peerName ? `Loading call with ${callModal.peerName}…` : 'Loading call…'} />}>
          <CallModal
            open={callModal.open}
            type={callModal.type}
            peerName={callModal.peerName}
            peerAvatar={callModal.peerAvatar}
            isIncoming={callModal.incoming}
            callId={callModal.callId}
            peerId={callModal.peerId}
            conversationId={callModal.conversationId}
            onAccept={onCallAccept}
            onReject={onCallRejectOrEnd}
            onEnd={onCallRejectOrEnd}
            onMissed={onCallMissed}
          />
        </Suspense>
      )}
      {statusViewer && (
        <Suspense fallback={<ModalFallback label="Loading status…" onClose={() => setStatusViewer(null)} />}>
          <StatusViewer
            statuses={statusViewer.statuses}
            startIndex={statusViewer.idx}
            onClose={() => setStatusViewer(null)}
          />
        </Suspense>
      )}
      {showCommandPalette && (
        <Suspense fallback={<ModalFallback label="Loading commands…" onClose={() => setShowCommandPalette(false)} />}>
          <CommandPalette
            onClose={() => setShowCommandPalette(false)}
            actions={{
              onNewChat,
              onNewGroup,
              onNewStatus,
              onSettings,
              onSaved,
              onCalls: () => (onOpenNav ? openNav('calls') : onCalls()),
              onNotifications,
              onLeaderboard,
              onHighlights,
              onToggleTheme,
              onLogout,
              // Navigation commands use the exact nav handler, then land focus
              // on the matching nav item once the palette has closed (the focus
              // trap restores the opener first; this runs after it).
              onOpenChats: () => openNav('chats'),
              onOpenStatus: () => openNav('status'),
              onOpenCommunities: () => openNav('communities'),
              onOpenChannels: () => openNav('channels'),
              onOpenAI: () => openNav('ai'),
            }}
          />
        </Suspense>
      )}
      {forwardMsg && (
        <div ref={forwardRef} tabIndex={-1} className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 modal-entrance" onClick={closeForward} role="dialog" aria-modal="true" aria-labelledby="forward-message-title">
          <div className="bg-card rounded-2xl w-full max-w-md max-h-[80vh] flex flex-col border border-border kryzen-glass-strong modal-entrance" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-border flex justify-between items-center">
              <h2 id="forward-message-title" className="font-semibold text-base">Forward message</h2>
              <button onClick={() => setForwardMsg(null)} aria-label="Close forward dialog" className="p-2 hover:bg-muted rounded-full transition-colors min-w-[44px] min-h-[44px] flex items-center justify-center"><X className="w-4 h-4" /></button>
            </div>
            <div className="p-3 border-b bg-muted border-border">
              <p className="text-sm line-clamp-2">{forwardMsg.content}</p>
            </div>
            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {conversations.map((c: any) => (
                <label key={c.id} className="min-h-[48px] flex items-center gap-3 p-2 hover:bg-muted rounded-xl cursor-pointer transition-colors">
                  <input type="checkbox" id={`fwd-${c.id}`} className="w-5 h-5 shrink-0" />
                  <div className="w-8 h-8 rounded-full bg-gradient-to-br from-primary to-accent text-primary-foreground flex items-center justify-center text-xs">{c.title?.[0]}</div>
                  <span className="text-sm font-medium flex-1 truncate">{c.title}</span>
                </label>
              ))}
            </div>
            <div className="p-3 border-t border-border flex gap-2">
              <button onClick={() => setForwardMsg(null)} className="flex-1 min-h-[44px] py-2 rounded-xl bg-muted transition-colors hover:bg-muted/80">Cancel</button>
              <button onClick={() => {
                const ids: number[] = []
                conversations.forEach((c: any) => {
                  const el = document.getElementById(`fwd-${c.id}`) as HTMLInputElement
                  if (el?.checked) ids.push(c.id)
                })
                if (ids.length === 0) return toast('Select at least one chat', 'error')
                onForward(ids)
              }} className="flex-1 min-h-[44px] py-2 rounded-xl bg-primary text-primary-foreground font-medium transition-colors hover:bg-primary/90">Forward</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
