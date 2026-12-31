import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuthStore } from '../store/auth'
import { authApi } from '../services/api'
import { navPostAuth } from '../utils/invite'
import { FirebaseAuth } from '../components/FirebaseAuth'
import { DeactivatedAppeal } from '../components/DeactivatedAppeal'
import {
  Eye, EyeOff, Lock, User, Loader2, ArrowRight, Send,
  ShieldCheck, Zap, MessageCircle, Sparkles, Check, Heart, AlertTriangle,
  Fingerprint,
} from 'lucide-react'
import { startAuthentication } from '@simplewebauthn/browser'
import { passkeyApi } from '../services/api'
import { usePrefersReducedMotion } from '../hooks/useMediaQuery'

type Particle = { left: string; size: number; duration: string; delay: string; color: string; bottom: string }
type DemoMsg = { id: number; from: 'them' | 'me'; text: string; likes: number; liked: boolean }

const TYPE_WORDS = ['your universe.', 'your people.', 'your crew.', 'your story.']
const CANNED_REPLIES = [
  'That was instant — imagine groups, calls and Kronizen AI ⚡',
  'Delivered before you even blinked ✨',
  'Tap the ❤️ on my bubble — try it!',
  'Now imagine groups, calls, Kronizen AI… all here 🔥',
]
const MARQUEE_PILLS = ['⚡ Real-time', '🔒 Private chats', '👥 Groups', '📞 Calls', '🎨 Themes', '📎 Media', '🔔 Push', '🤖 Kronizen AI', '😀 Reactions', '📌 Polls']

/* Live playground: type + get a reply. 100% local — no account needed. */
function DemoChat({ idPrefix }: { idPrefix: string }) {
  const [msgs, setMsgs] = useState<DemoMsg[]>([
    { id: 1, from: 'them', text: 'Hey! This is a live demo — send me something 👇', likes: 3, liked: false },
  ])
  const [draft, setDraft] = useState('')
  const [typing, setTyping] = useState(false)
  const replyIdx = useRef(0)
  const idRef = useRef(2)
  const scrollRef = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
  }, [msgs, typing])
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const send = () => {
    const text = draft.trim()
    if (!text || typing) return
    setMsgs(m => [...m, { id: idRef.current++, from: 'me', text, likes: 0, liked: false }])
    setDraft('')
    setTyping(true)
    timer.current = setTimeout(() => {
      setTyping(false)
      const reply = CANNED_REPLIES[replyIdx.current++ % CANNED_REPLIES.length]
      setMsgs(m => [...m, { id: idRef.current++, from: 'them', text: reply, likes: 0, liked: false }])
    }, 1100)
  }

  const toggleLike = (id: number) =>
    setMsgs(m => m.map(x => (x.id === id ? { ...x, liked: !x.liked, likes: x.likes + (x.liked ? -1 : 1) } : x)))

  return (
    <div className="rounded-2xl bg-[var(--material-card)] border border-[var(--k-border)] backdrop-blur-xl overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[var(--k-border)]">
        <span className="auth-pulse-ring w-2.5 h-2.5 rounded-full bg-emerald-400" />
        <p className="text-xs font-bold tracking-widest text-muted-foreground">LIVE DEMO — NO ACCOUNT NEEDED</p>
      </div>
      <div ref={scrollRef} className="auth-demo-scroll px-3.5 py-3 space-y-2.5 max-h-56 overflow-y-auto">
        {msgs.map(m => (
          <div key={m.id} className={`auth-msg-in auth-bubble-hover relative rounded-2xl px-3.5 py-2 max-w-[85%] text-[13px] leading-snug ${m.from === 'me' ? 'ml-auto bg-white text-slate-900 border border-[var(--k-border)] rounded-br-md shadow-lg' : 'bg-[var(--material-control)] text-[var(--text-primary)] border border-[var(--k-border)] rounded-bl-md'}`}>
            <p>{m.text}</p>
            <button
              type="button"
              onClick={() => toggleLike(m.id)}
              aria-label={m.liked ? 'Unlike message' : 'Like message'}
              aria-pressed={m.liked}
              className={`auth-react-bar absolute -bottom-5 ${m.from === 'me' ? 'left-2' : 'right-2'} min-w-[44px] min-h-[44px] flex items-center justify-center gap-1 px-2 rounded-full text-[11px] font-bold shadow-lg ${m.liked ? 'bg-pink-500 text-white' : 'bg-[var(--bg-elevated)] text-muted-foreground border border-[var(--k-border)]'}`}
            >
              <Heart key={`${m.id}-${m.liked}`} className={`w-3 h-3 auth-like-pop ${m.liked ? 'fill-current' : ''}`} />
              {m.likes > 0 && m.likes}
            </button>
          </div>
        ))}
        {typing && (
          <div className="auth-msg-in flex items-center gap-2 bg-[var(--material-control)] border border-[var(--k-border)] rounded-2xl rounded-bl-md px-3.5 py-2.5 w-fit">
            <span className="flex gap-1 typing-indicator"><span /><span /><span /></span>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 pb-3">
        <input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') send() }}
          placeholder="Type here, hit Enter…"
          aria-label="Try the live demo chat"
          className="flex-1 min-w-0 min-h-[44px] bg-[var(--material-control)] border border-[var(--k-border)] rounded-full px-4 py-2 text-base text-[var(--text-primary)] placeholder:text-muted-foreground outline-none focus:border-cyan-300/60 focus:bg-[var(--material-control-hover)] transition-colors"
        />
        <button
          type="button"
          onClick={send}
          aria-label="Send demo message"
          className="w-11 h-11 shrink-0 rounded-full kryzen-accent-gradient flex items-center justify-center text-white shadow-lg active:scale-95 transition-transform"
        >
          <Send className="w-4 h-4" />
        </button>
      </div>
      <span className="hidden">{idPrefix}</span>
    </div>
  )
}

export default function LoginPage() {
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [pkBusy, setPkBusy] = useState(false)
  const [show, setShow] = useState(false)
  const [caps, setCaps] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [verifyStep, setVerifyStep] = useState(false)
  const [code, setCode] = useState('')
  const [verifyBusy, setVerifyBusy] = useState(false)
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null)
  const [deactivated, setDeactivated] = useState<string | null>(null)
  const [glow, setGlow] = useState({ x: 50, y: 28 })
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, active: false })
  const [mag, setMag] = useState({ x: 0, y: 0 })
  const reducedMotion = usePrefersReducedMotion()
  const { login, loading, setToken, setUser } = useAuthStore()
  const nav = useNavigate()

  /* Typewriter headline */
  const [wordIdx, setWordIdx] = useState(0)
  const [chars, setChars] = useState(TYPE_WORDS[0].length)
  const [deleting, setDeleting] = useState(true)
  useEffect(() => {
    if (reducedMotion) return
    const word = TYPE_WORDS[wordIdx % TYPE_WORDS.length]
    let delay = deleting ? 32 : 65
    if (!deleting && chars === word.length) delay = 1700
    if (deleting && chars === 0) delay = 350
    const t = setTimeout(() => {
      if (!deleting && chars === word.length) { setDeleting(true); return }
      if (deleting && chars === 0) {
        setDeleting(false)
        setWordIdx(i => (i + 1) % TYPE_WORDS.length)
        return
      }
      setChars(c => c + (deleting ? -1 : 1))
    }, delay)
    return () => clearTimeout(t)
  }, [chars, deleting, wordIdx, reducedMotion])
  const typed = reducedMotion ? TYPE_WORDS[0] : TYPE_WORDS[wordIdx % TYPE_WORDS.length].slice(0, chars)

  const particles = useMemo<Particle[]>(
    () => reducedMotion ? [] :
      Array.from({ length: 26 }, (_, i) => ({
        left: `${(i * 37.7 + 11) % 100}%`,
        bottom: `${(i * 23.3) % 40}%`,
        size: 2 + ((i * 7) % 4),
        duration: `${7 + ((i * 13) % 9)}s`,
        delay: `${(i * 0.7) % 8}s`,
        color: i % 3 === 0 ? '#a78bfa' : i % 3 === 1 ? '#67e8f9' : '#f9a8d4',
      })),
    [reducedMotion]
  )

  const isDeactivatedErr = (err: any) => err?.response?.status === 403

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    const email = identifier.trim()
    if (!email || !password) { setError('Please fill all fields'); return }
    if (!email.includes('@')) { setError('Enter your email address'); return }
    try {
      const data = await login(email, password)
      // Every password sign-in requires a fresh inbox code.
      if (data?.login_step === 'verify_code') {
        setVerifyStep(true)
        setCode('')
        setVerifyMsg(`We sent a 6-digit sign-in code to ${email} — enter it below.`)
        return
      }
      navPostAuth(nav)
    } catch (err: any) {
      if (isDeactivatedErr(err)) { setDeactivated(email); return }
      setError(err.response?.data?.detail || err.message || 'Login failed')
    }
  }

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (code.trim().length !== 6) { setError('Enter the 6-digit code'); return }
    setVerifyBusy(true)
    try {
      // Redeeming the login code verifies the inbox AND opens the session.
      const res = await authApi.verifyLogin(identifier.trim(), code.trim())
      if (res.success) {
        setToken(res.data.access_token)
        setUser(res.data.user)
        navPostAuth(nav)
      } else {
        setError(res.message || 'Verification failed')
      }
    } catch (err: any) {
      if (isDeactivatedErr(err)) { setDeactivated(identifier.trim()); return }
      setError(err.response?.data?.detail || 'Invalid or expired code')
    } finally {
      setVerifyBusy(false)
    }
  }

  const handleResend = async () => {
    setError(null)
    setVerifyMsg(null)
    setVerifyBusy(true)
    try {
      // Re-run password login: it issues a fresh sign-in code.
      await login(identifier.trim(), password)
      setVerifyMsg('New code sent — check your inbox (and spam).')
    } catch (err: any) {
      if (isDeactivatedErr(err)) { setDeactivated(identifier.trim()); return }
      setError(err.response?.data?.detail || 'Could not resend the code yet — wait a minute and retry')
    } finally {
      setVerifyBusy(false)
    }
  }

  // Passkey sign-in: identifier filled = that account, empty = usernameless
  // (browser offers a registered passkey, account resolved server-side).
  const handlePasskey = async () => {
    if (pkBusy) return
    setError('')
    setPkBusy(true)
    try {
      const id = identifier.trim() || undefined
      const opt = await passkeyApi.loginOptions(id)
      if (!opt?.success) throw new Error(opt?.message || 'Passkeys not set up for this account.')
      const credential = await startAuthentication({ optionsJSON: opt.data.options })
      const res = await passkeyApi.loginVerify({ identifier: id, challenge_id: opt.data.challenge_id, credential })
      if (res?.success) {
        setToken(res.data.access_token)
        setUser(res.data.user)
        navPostAuth(nav)
      } else throw new Error(res?.message || 'Sign-in rejected.')
    } catch (e: any) {
      if (e?.name === 'NotAllowedError') setError('Cancelled — no sign-in happened.')
      else if (e?.response?.status === 403) setDeactivated(identifier.trim())
      else setError(e?.response?.data?.detail || e?.message || 'Passkey sign-in failed.')
    } finally {
      setPkBusy(false)
    }
  }

  // Exchanges a Firebase ID token for a regular app session.
  // NOTE: must go through the auth store (not raw localStorage) — the
  // Protected/PublicOnly guards read store state, so a direct localStorage
  // write leaves /chat bouncing back to /login until a full page reload.
  const handleFirebaseSession = async (idToken: string) => {    const res = await authApi.firebase(idToken)
    if (res.success) {
      setToken(res.data.access_token)
      setUser(res.data.user)
      navPostAuth(nav)
    } else {
      throw new Error(res.message || 'Could not start your session.')
    }
  }

  const onTilt = (e: React.MouseEvent<HTMLDivElement>) => {
    if (reducedMotion) return
    const r = e.currentTarget.getBoundingClientRect()
    const px = (e.clientX - r.left) / r.width - 0.5
    const py = (e.clientY - r.top) / r.height - 0.5
    setTilt({ rx: -py * 7, ry: px * 9, active: true })
  }
  const onMag = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (reducedMotion) return
    const r = e.currentTarget.getBoundingClientRect()
    setMag({ x: ((e.clientX - r.left) / r.width - 0.5) * 8, y: ((e.clientY - r.top) / r.height - 0.5) * 6 })
  }

  return (
    <main
      className="auth-stage min-h-screen relative overflow-hidden flex flex-col lg:flex-row"
      style={{ ['--mx' as any]: `${glow.x}%`, ['--my' as any]: `${glow.y}%` } as React.CSSProperties}
      onMouseMove={(e) => {
        if (reducedMotion) return
        const r = e.currentTarget.getBoundingClientRect()
        setGlow({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 })
      }}
    >
      <div className="auth-grid-overlay" aria-hidden="true" />
      <div className="auth-orb auth-orb-a" aria-hidden="true" />
      <div className="auth-orb auth-orb-b" aria-hidden="true" />
      <div className="auth-orb auth-orb-c" aria-hidden="true" />
      {particles.map((p, i) => (
        <span
          key={i}
          className="auth-particle"
          style={{
            left: p.left, bottom: p.bottom, width: p.size, height: p.size,
            background: p.color, boxShadow: `0 0 10px ${p.color}`,
            animationDuration: p.duration, animationDelay: p.delay,
          }}
        />
      ))}

      {/* ── Left: form ─────────────────────────────── */}
      <div className="flex-1 min-w-0 flex items-center justify-center px-5 sm:px-10 py-10 relative z-10">
        <div className="w-full max-w-md min-w-0">
          <Link to="/" className="auth-form-entrance inline-flex min-h-[44px] items-center gap-3 group">
            <span className="auth-logo-orb w-11 h-11 rounded-2xl flex items-center justify-center text-white transition-transform group-hover:scale-110 group-hover:rotate-6">
              <MessageCircle className="w-5 h-5" />
            </span>
            <span className="leading-tight">
              <span className="block font-extrabold text-lg tracking-tight landing-hero-title">Kronizen</span>
              <span className="block text-[11px] text-muted-foreground tracking-widest uppercase">Connect • Chat • Share</span>
            </span>
          </Link>

          <div className="auth-form-entrance mt-7">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-[11px] font-semibold tracking-wide">
              <Sparkles className="w-3 h-3" /> WELCOME BACK
            </span>
            <h1 aria-label="Sign in to your universe" className="mt-3 text-4xl font-extrabold tracking-tight leading-[1.05] min-h-[5.2rem]">
              <span aria-hidden="true">Sign in to<br /><span className="auth-gradient-word">{typed}</span>{!reducedMotion && <span className="auth-caret" />}</span>
            </h1>
            <p className="text-muted-foreground mt-2 text-sm">Pick up every conversation right where you left it.</p>
          </div>

          <div
            className="auth-tilt-wrap auth-form-entrance mt-6"
            onMouseMove={onTilt}
            onMouseLeave={() => setTilt({ rx: 0, ry: 0, active: false })}
          >
            <div
              className={`auth-card auth-tilt rounded-3xl p-6 sm:p-7 min-w-0 max-w-full overflow-hidden ${tilt.active ? '' : 'auth-tilt-reset'}`}
              style={{ ['--rx' as any]: `${tilt.rx}deg`, ['--ry' as any]: `${tilt.ry}deg` } as React.CSSProperties}
            >
              {deactivated ? (
                <>
                  <DeactivatedAppeal email={deactivated} />
                  <button
                    type="button"
                    onClick={() => { setDeactivated(null); setError(null) }}
                    className="mt-3 w-full min-h-[44px] py-3 rounded-2xl border border-[var(--k-border)] bg-[var(--material-control)] hover:bg-[var(--material-control-hover)] text-sm font-semibold transition-colors"
                  >
                    Use a different account
                  </button>
                </>
              ) : (
              <>
              <form onSubmit={handleSubmit} className="space-y-4">
                {error && (
                  <div key={error} className="auth-error-shake p-3 rounded-xl bg-destructive/10 border border-destructive/25 text-destructive text-sm" role="alert">
                    {error}
                  </div>
                )}
                <div>
                  <label htmlFor="login-email" className="text-[13px] font-semibold text-muted-foreground">Email</label>
                  <div className="auth-field auth-input mt-1.5 flex items-center gap-2.5 px-4 min-w-0 max-w-full overflow-hidden">
                    <User className="w-4 h-4 text-muted-foreground shrink-0" />
                    <input id="login-email"
                      value={identifier}
                      onChange={e => setIdentifier(e.target.value)}
                      placeholder="you@example.com"
                      type="email"
                      autoComplete="email"
                      autoFocus
                      className="bg-transparent flex-1 min-w-0 w-full py-3 outline-none text-base"
                    />
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <label htmlFor="login-password" className="text-[13px] font-semibold text-muted-foreground">Password</label>
                    <Link to="/forgot-password" className="min-h-[44px] inline-flex items-center text-sm text-primary hover:underline font-medium px-2 py-2 -mr-2">Forgot?</Link>
                  </div>
                  <div className="auth-field auth-input mt-1.5 flex items-center gap-2.5 px-4 min-w-0 max-w-full overflow-hidden">
                    <Lock className="w-4 h-4 text-muted-foreground shrink-0" />
                    <input id="login-password"
                      type={show ? 'text' : 'password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      onKeyUp={e => setCaps(!!(e as any).getModifierState?.('CapsLock'))}
                      onBlur={() => setCaps(false)}
                      placeholder="••••••••"
                      autoComplete="current-password"
                      className="bg-transparent flex-1 min-w-0 w-full py-3 outline-none text-base"
                    />
                    <button
                      type="button"
                      onClick={() => setShow(!show)}
                      aria-label={show ? 'Hide password' : 'Show password'}
                      className="w-11 h-11 shrink-0 flex items-center justify-center text-muted-foreground hover:text-foreground transition-all"
                    >
                      {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {caps && (
                    <p className="auth-msg-in mt-1.5 flex items-center gap-1.5 text-xs text-[var(--warning)]">
                      <AlertTriangle className="w-3.5 h-3.5" /> Caps Lock is on
                    </p>
                  )}
                </div>
                <button
                  disabled={loading}
                  onMouseMove={onMag}
                  onMouseLeave={() => setMag({ x: 0, y: 0 })}
                  style={{ transform: `translate(${mag.x}px, ${mag.y}px)` }}
                  className="auth-submit-btn auth-btn-shine auth-magnetic w-full py-3.5 rounded-2xl text-white font-bold text-[15px] disabled:opacity-60 flex items-center justify-center gap-2 group"
                >
                  {loading ? (
                    <><Loader2 className="w-4 h-4 animate-spin" /> Signing you in...</>
                  ) : (
                    <>Sign In <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-1.5" /></>
                  )}
                </button>
              </form>

              {verifyStep && (
                <form onSubmit={handleVerify} className="mt-4 p-4 rounded-2xl bg-primary/10 border border-primary/20">
                  <p className="text-sm font-semibold">Enter your sign-in code</p>
                  {verifyMsg && <p role="status" className="text-sm text-muted-foreground mt-1">{verifyMsg}</p>}
                  <input aria-label="6-digit sign-in code"
                    value={code}
                    onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6-digit code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    className="auth-input w-full min-w-0 max-w-full mt-3 px-4 py-3 outline-none text-base text-center tracking-[0.5em]"
                  />
                  <button disabled={verifyBusy} className="auth-submit-btn w-full py-3 mt-3 rounded-xl text-white font-semibold disabled:opacity-50">
                    {verifyBusy ? 'Verifying...' : 'Verify & sign in'}
                  </button>
                  <button type="button" disabled={verifyBusy} onClick={handleResend} className="mt-1 min-h-[44px] px-2 -ml-2 text-sm text-primary hover:underline font-medium disabled:opacity-50">
                    Resend code
                  </button>
                </form>
              )}

              <div className="auth-marquee mt-5 -mx-1">
                <div className="auth-marquee-track">
                  {[...MARQUEE_PILLS, ...MARQUEE_PILLS].map((p, i) => (
                    <span key={i} className="shrink-0 px-2.5 py-1 rounded-full bg-[var(--material-control)] border border-[var(--k-border)] text-[11px] text-muted-foreground">{p}</span>
                  ))}
                </div>
              </div>

              <div className="mt-5">
                <div className="flex items-center gap-3 text-[11px] uppercase tracking-widest">
                  <div className="flex-1 border-t border-[var(--k-border)]" aria-hidden="true" />
                  <span className="text-muted-foreground">or continue with</span>
                  <div className="flex-1 border-t border-[var(--k-border)]" aria-hidden="true" />
                </div>
                <div className="mt-4">
                  <FirebaseAuth onSession={handleFirebaseSession} tabs={['google']} />
                </div>
                <button
                  type="button"
                  onClick={handlePasskey}
                  disabled={pkBusy}
                  className="mt-3 w-full min-h-[44px] py-3 rounded-2xl border border-[var(--k-border)] bg-[var(--material-control)] hover:bg-[var(--material-control-hover)] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-60 transition-colors"
                >
                  {pkBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Fingerprint className="w-4 h-4" />}
                  {pkBusy ? 'Follow the browser prompt…' : 'Sign in with passkey'}
                </button>
              </div>
              </>
              )}
            </div>
          </div>

          {/* Mobile demo */}
          <div className="lg:hidden mt-5">
            <DemoChat idPrefix="m" />
          </div>

          <p className="auth-form-entrance text-sm text-center text-muted-foreground mt-5">
            New to Kronizen? <Link to="/signup" className="inline-flex min-h-[44px] items-center px-1 text-primary font-bold hover:underline">Create an account</Link>
          </p>
          <div className="auth-form-entrance mt-4 flex items-center justify-center gap-4 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1"><ShieldCheck className="w-3.5 h-3.5 text-[var(--success)]" /> Encrypted</span>
            <span className="flex items-center gap-1"><Zap className="w-3.5 h-3.5 text-[var(--warning)]" /> Instant delivery</span>
            <span className="flex items-center gap-1"><Check className="w-3.5 h-3.5 text-[var(--accent-tertiary)]" /> No ads</span>
          </div>
        </div>
      </div>

      {/* ── Right: animated showcase (desktop) ─────── */}
      <section aria-label="Kronizen preview" className="hidden lg:flex flex-1 items-center justify-center p-10 relative overflow-hidden">
        <div className="absolute inset-0 kryzen-accent-cover opacity-55" aria-hidden="true" />
        <div className="auth-mesh-bg" aria-hidden="true" />
        <div className="auth-marquee-ring absolute w-[560px] h-[560px] rounded-full opacity-10 blur-sm" aria-hidden="true" />
        <div className="auth-spin-slow absolute w-[440px] h-[440px] rounded-full border border-dashed border-white/10" aria-hidden="true" />

        <div className="relative w-full max-w-md text-white my-auto">
          <div className="auth-showcase-bubble auth-float-slow auth-bubble-hover rounded-3xl p-4 bg-white/10 border border-white/15 backdrop-blur-xl shadow-2xl" style={{ animationDelay: '0.1s' }}>
            <div className="flex gap-2.5">
              <div className="w-9 h-9 rounded-full bg-gradient-to-br from-pink-500 to-orange-400 shrink-0 ring-2 ring-white/30" />
              <div>
                <p className="text-sm font-medium">Hey! Are we still on for tomorrow? ✨</p>
                <p className="text-[11px] text-white/60 mt-1">10:42 AM</p>
              </div>
            </div>
          </div>

          <div className="auth-showcase-bubble auth-float-slower auth-bubble-hover rounded-3xl p-4 mt-4 ml-14 bg-white text-slate-900 shadow-2xl" style={{ animationDelay: '0.25s' }}>
            <div className="flex gap-2.5 justify-end">
              <div>
                <p className="text-sm font-medium">Absolutely! Can't wait 🎉</p>
                <p className="text-[11px] text-slate-400 mt-1 text-right">10:43 AM ✓✓</p>
              </div>
              <div className="w-9 h-9 rounded-full kryzen-accent-gradient shrink-0" />
            </div>
          </div>

          <div className="auth-showcase-bubble mt-4" style={{ animationDelay: '0.4s' }}>
            <DemoChat idPrefix="d" />
          </div>

          <div className="auth-showcase-bubble mt-4 rounded-2xl auth-hero-quote px-6 py-4 flex items-center justify-between" style={{ animationDelay: '0.55s' }}>
            <div className="flex-1 text-center">
              <MessageCircle className="w-5 h-5 mx-auto text-cyan-300" aria-hidden="true" />
              <p className="mt-1.5 text-[11px] font-semibold text-white/75">Real-time chat</p>
            </div>
            <div className="w-px h-9 bg-white/15" />
            <div className="flex-1 text-center">
              <Sparkles className="w-5 h-5 mx-auto text-fuchsia-300" aria-hidden="true" />
              <p className="mt-1.5 text-[11px] font-semibold text-white/75">Groups &amp; channels</p>
            </div>
            <div className="w-px h-9 bg-white/15" />
            <div className="flex-1 text-center">
              <ShieldCheck className="w-5 h-5 mx-auto text-emerald-300" aria-hidden="true" />
              <p className="mt-1.5 text-[11px] font-semibold text-white/75">Free to start</p>
            </div>
          </div>
        </div>
      </section>
    </main>
  )
}
