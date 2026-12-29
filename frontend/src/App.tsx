import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useEffect, useState, useCallback, lazy, Suspense } from 'react'
import { applyRouteSeo } from './utils/seo'
import { useAuthStore } from './store/auth'
import { initTheme } from './store/theme'
import { useSettingsStore } from './store/settings'
import { applyAutoPackNow, isThemeAutoOn } from './utils/wallpapers'
import { useLockStore } from './store/lock'
import { LockScreen } from './components/LockScreen'
import { useToastStore } from './store/toast'
import { popDueReminders } from './utils/reminders'
import wsService from './services/websocket'
import { isNativeApp } from './services/api'
import { ErrorBoundary } from './components/ErrorBoundary'
import { LoadingState } from './components/LoadingState'
import { ToastContainer } from './components/Toast'
import { OfflineBanner } from './components/OfflineBanner'
import { BootSplash } from './components/BootSplash'

const LandingPage = lazy(() => import('./pages/LandingPage'))
const LoginPage = lazy(() => import('./pages/LoginPage'))
const SignupPage = lazy(() => import('./pages/SignupPage'))
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'))
const ChatPage = lazy(() => import('./pages/ChatPage'))
const JoinPage = lazy(() => import('./pages/JoinPage'))
const CommunityInvitePage = lazy(() => import('./pages/CommunityInvitePage'))
const ChannelLinkPage = lazy(() => import('./pages/ChannelLinkPage'))
const CallLinkPage = lazy(() => import('./pages/CallLinkPage'))
const UserPage = lazy(() => import('./pages/UserPage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const KBAIPage = lazy(() => import('./pages/KBAIPage'))
const AdminPage = lazy(() => import('./pages/AdminPage'))

function SeoRouteSync() {
  const { pathname } = useLocation()
  useEffect(() => {
    applyRouteSeo(pathname)
  }, [pathname])
  return null
}

function Protected({ children }: { children: React.ReactNode }) {
  const { user, token, initialized } = useAuthStore()
  if (!initialized) return <div className="h-screen flex items-center justify-center"><LoadingState text="Initializing..." /></div>
  if (!user || !token) return <Navigate to="/login" replace />
  return <>{children}</>
}

function AdminOnly({ children }: { children: React.ReactNode }) {
  const { user, token, initialized } = useAuthStore()
  if (!initialized) return <div className="h-screen flex items-center justify-center"><LoadingState text="Initializing..." /></div>
  if (!user || !token) return <Navigate to="/login" replace />
  if (!user.is_admin) return <Navigate to="/chat" replace />
  return <>{children}</>
}

function PublicOnly({ children }: { children: React.ReactNode }) {
  const { user, token, initialized } = useAuthStore()
  if (!initialized) return <div className="h-screen flex items-center justify-center"><LoadingState /></div>
  if (user && token) {
    // A group invite link opened while logged out resumes here after login.
    try {
      const pending = localStorage.getItem('kb_pending_invite')
      if (pending) {
        localStorage.removeItem('kb_pending_invite')
        return <Navigate to={`/join/${pending}`} replace />
      }
      const pendingCommunity = localStorage.getItem('kb_pending_community_invite')
      if (pendingCommunity) {
        localStorage.removeItem('kb_pending_community_invite')
        return <Navigate to={`/community-invite/${pendingCommunity}`} replace />
      }
      const pendingChannel = localStorage.getItem('kb_pending_channel')
      if (pendingChannel) {
        localStorage.removeItem('kb_pending_channel')
        return <Navigate to={`/channel/${pendingChannel}`} replace />
      }
      const pendingCallLink = localStorage.getItem('kb_pending_call_link')
      if (pendingCallLink) {
        localStorage.removeItem('kb_pending_call_link')
        return <Navigate to={`/call/${pendingCallLink}`} replace />
      }
    } catch {}
    return <Navigate to="/chat" replace />
  }
  return <>{children}</>
}

export default function App() {
  const init = useAuthStore(s=> s.init)
  const initialized = useAuthStore(s=> s.initialized)
  const [boot, setBoot] = useState(true)
  const endBoot = useCallback(() => setBoot(false), [])
  // Preset engine first so the settings accent (init) wins deterministically on boot.
  useEffect(()=>{ initTheme(); init()
    try {
      if (localStorage.getItem('kb_user')) {
        const warm = () => { void import('./pages/ChatPage') }
        if ('requestIdleCallback' in window) (window as any).requestIdleCallback(warm, { timeout: 1500 })
        else setTimeout(warm, 300)
      }
    } catch {}
  }, [])
  // Auto-magic themes: apply the time-of-day pack on boot and re-check
  // every 15 minutes. No-op unless the Auto toggle is on; a manual edit
  // anywhere switches auto back off (see settings.update).
  useEffect(() => {
    const run = () => {
      try {
        if (!isThemeAutoOn()) return
        const s = useSettingsStore.getState()
        void applyAutoPackNow(
          { theme: s.theme, accent_color: s.accent_color, chat_wallpaper: s.chat_wallpaper },
          s.update,
        )
      } catch {}
    }
    run()
    const t = setInterval(run, 15 * 60 * 1000)
    return () => clearInterval(t)
  }, [])
  const lockEnabled = useLockStore(s => s.enabled)
  const unlocked = useLockStore(s => s.unlocked)

  // Auto-lock: tab hidden for 60s+ relocks (only when a lock is set up).
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const onVis = () => {
      const st = useLockStore.getState()
      if (document.hidden) {
        if (st.enabled && st.unlocked) t = setTimeout(() => useLockStore.getState().lock(), 60000)
      } else if (t) {
        clearTimeout(t)
        t = null
      }
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      if (t) clearTimeout(t)
    }
  }, [])

  // Reminder ticker: fires due message reminders as a popup + toast,
  // then clears them. Runs app-wide so it works from any screen.
  useEffect(() => {
    const tick = () => {
      let fired: ReturnType<typeof popDueReminders> = []
      try {
        fired = popDueReminders(Date.now())
      } catch {}
      for (const r of fired) {
        try {
          if ('Notification' in window && Notification.permission === 'granted') {
            const n = new Notification('⏰ Reminder', {
              body: `${r.sender} in ${r.convTitle}: ${r.snippet}`,
            })
            n.onclick = () => {
              try {
                window.focus()
              } catch {}
              n.close()
            }
          }
        } catch {}
        try {
          useToastStore.getState().push(`⏰ Reminder — ${r.sender}: ${r.snippet}`, 'info')
        } catch {}
      }
    }
    tick()
    const t = setInterval(tick, 30000)
    // Phase 27: server reminders fired while the app is open arrive over
    // WS (offline, they arrive as push instead — never both).
    const off = wsService.on('reminder.fired', (r: any) => {
      const sender = r?.sender_name || 'Someone'
      const snippet = r?.snippet || ''
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          const n = new Notification('⏰ Reminder', {
            body: `${sender} in ${r?.conv_title || 'Chat'}: ${snippet}`,
          })
          n.onclick = () => { try { window.focus() } catch {}; n.close() }
        }
      } catch {}
      try {
        useToastStore.getState().push(`⏰ Reminder — ${sender}: ${snippet}`, 'info')
      } catch {}
    })
    return () => { clearInterval(t); off && off() }
  }, [])

  if (lockEnabled && !unlocked) {
    return (
      <ErrorBoundary>
        <LockScreen />
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      {boot && <BootSplash onDone={endBoot} ready={initialized} />}
      <BrowserRouter>
        <SeoRouteSync />
        <Suspense fallback={<div className="h-screen flex items-center justify-center"><LoadingState text="Loading..." /></div>}>
          <Routes>
            {/* Marketing landing is web-only: inside the native shell there is
                nothing to download, so skip straight to login (PublicOnly
                bounces signed-in users to /chat). */}
            <Route path="/" element={isNativeApp() ? <Navigate to="/login" replace /> : <LandingPage />} />
            <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
            <Route path="/signup" element={<PublicOnly><SignupPage /></PublicOnly>} />
            <Route path="/forgot-password" element={<PublicOnly><ForgotPasswordPage /></PublicOnly>} />
            <Route path="/join/:token" element={<JoinPage />} />
            <Route path="/community-invite/:code" element={<CommunityInvitePage />} />
            <Route path="/channel/:id" element={<ChannelLinkPage />} />
            <Route path="/call/:token" element={<CallLinkPage />} />
          <Route path="/u/:username" element={<UserPage />} />
            <Route path="/settings" element={<Protected><SettingsPage /></Protected>} />
            <Route path="/chat" element={<Protected><ChatPage /></Protected>} />
            <Route path="/ai" element={<Protected><KBAIPage /></Protected>} />
            <Route path="/admin" element={<AdminOnly><AdminPage /></AdminOnly>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
        <ToastContainer />
        <OfflineBanner />
      </BrowserRouter>
    </ErrorBoundary>
  )
}
