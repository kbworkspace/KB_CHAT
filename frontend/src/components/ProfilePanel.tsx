import { useEffect, useRef, useState } from 'react'
import { useAuthStore } from '../store/auth'
import { uploadApi, usersApi } from '../services/api'
import { X, Camera, QrCode, Trash2, Eye, BadgeCheck, LogOut, AtSign } from 'lucide-react'
import { initials } from '../utils/format'
import { displayAbout } from '../utils/aboutText'
import { totalXp, sentCount, levelFor } from '../utils/levels'
import QRProfile from './QRProfile'
import { useEscapeKey, useFocusTrap } from '../hooks/useDismiss'

const ABOUT_MAX = 140

export function ProfilePanel({ onClose }: { onClose:()=>void }) {
  const { user, setUser, logout } = useAuthStore()
  const [displayName, setDisplayName]=useState(user?.display_name || '')
  const [about, setAbout]=useState(displayAbout(user?.about))
  const [saving, setSaving]=useState(false)
  const [uploading, setUploading]=useState(false)
  const [msg, setMsg]=useState<string | null>(null)
  const [showQR, setShowQR]=useState(false)
  const [preview, setPreview]=useState<string|null>(null)
  const [showPreview, setShowPreview]=useState(false)
  // Object-URL lifecycle: only blob: previews need revoking (server URLs
  // must never be revoked). Revoked on replace + unmount.
  const previewUrlRef = useRef<string|null>(null)
  const setBlobPreview = (url: string | null) => {
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      try { URL.revokeObjectURL(previewUrlRef.current) } catch {}
    }
    previewUrlRef.current = url
    setPreview(url)
  }
  useEffect(() => () => {
    if (previewUrlRef.current && previewUrlRef.current.startsWith('blob:')) {
      try { URL.revokeObjectURL(previewUrlRef.current) } catch {}
    }
  }, [])
  const [fit, setFit]=useState<'cover'|'contain'>('cover')
  const [removing, setRemoving]=useState(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  useEscapeKey(() => setShowPreview(false), showPreview)
  useFocusTrap(previewRef, showPreview)

  const handleSave=async ()=>{
    setSaving(true)
    setMsg(null)
    try {
      const res = await usersApi.updateMe({ display_name: displayName, about })
      if (res.success) {
        setUser(res.data)
        setMsg('Profile updated')
      }
    } catch (e:any) {
      setMsg(e.response?.data?.message || 'Failed')
    } finally { setSaving(false) }
  }

  const handleAvatar=async (e:React.ChangeEvent<HTMLInputElement>)=>{
    const file=e.target.files?.[0]
    if (!file) return
    // local preview before upload
    const url = URL.createObjectURL(file)
    setBlobPreview(url)
    setShowPreview(true)
    setUploading(true)
    try {
      const res = await uploadApi.avatar(file)
      if (res.success) {
        const updated = {...user!, avatar_url: res.data.avatar_url}
        setUser(updated as any)
        setBlobPreview(res.data.avatar_url)
        setMsg('Avatar updated — persists across devices')
      }
    } catch (err:any) {
      setMsg(err.response?.data?.message || 'Avatar upload failed')
    } finally {
      setUploading(false)
      e.target.value=''
    }
  }

  const handleLogout=async ()=>{
    await logout()
    window.location.href='/login'
  }

  const handleRemove=async ()=>{
    if (!user?.avatar_url) return
    if (!confirm('Remove profile photo?')) return
    setRemoving(true)
    try {
      const res = await usersApi.updateMe({ avatar_url: null })
      if (res.success) {
        setUser(res.data)
        setBlobPreview(null)
        setMsg('Avatar removed')
      } else {
        // fallback: clear locally and rely on backend null
        setUser({...user!, avatar_url: null} as any)
        setBlobPreview(null)
        setMsg('Avatar removed')
      }
    } catch (e:any) {
      setMsg(e.response?.data?.message || 'Remove failed')
    } finally { setRemoving(false) }
  }

  if (!user) return null
  const avatarSrc = preview || user.avatar_url
  const dirty = displayName !== (user.display_name || '') || about !== displayAbout(user.about)
  const verified = (user as any).email_verified
  return (
    <div className="h-full flex flex-col bg-card">
      {/* Cover header */}
      <div className="profile-cover relative z-10 shrink-0 h-20 kryzen-accent-cover overflow-hidden border-b border-subtle">
        <div className="absolute -top-10 -right-8 w-36 h-36 rounded-full bg-white/[0.06] blur-2xl" />
        <div className="absolute -bottom-12 -left-6 w-32 h-32 rounded-full bg-black/25 blur-2xl" />
        <span className="absolute bottom-2 left-5 flex items-center gap-1 rounded-full bg-black/35 px-2 py-0.5 text-white text-xs font-semibold tracking-wide" aria-hidden="true">
          <AtSign className="w-3 h-3"/> {user.username}
        </span>
        <button onClick={onClose} className="absolute top-3 right-3 w-11 h-11 flex items-center justify-center rounded-full bg-black/30 text-white hover:bg-black/50 transition active:scale-95" aria-label="Close profile">
          <X className="w-4 h-4"/>
        </button>
      </div>

      <div className="profile-scroll flex-1 overflow-y-auto overscroll-contain">
        {/* Identity block below the cover */}
        <div className="px-6 pt-4">
          <div className="relative w-fit">
            <div className="kryzen-avatar-material w-24 h-24 rounded-full overflow-hidden flex items-center justify-center text-white text-xl font-bold ring-2 ring-card">
              {avatarSrc ? <img src={avatarSrc} alt="" className={`w-full h-full ${fit==='cover'?'object-cover':'object-contain bg-muted'}`} /> : initials(user.display_name)}
            </div>
            <button type="button" disabled={uploading} onClick={() => avatarInputRef.current?.click()} className="absolute bottom-0 right-0 w-11 h-11 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-md ring-2 ring-card transition active:scale-95 disabled:opacity-60 hover:bg-primary/90" aria-label="Change profile photo" title="Change profile photo">
              <Camera className="w-5 h-5"/>
            </button>
            <input ref={avatarInputRef} type="file" className="hidden" accept="image/*" onChange={handleAvatar} disabled={uploading} aria-hidden="true" tabIndex={-1} />
          </div>

          <h2 className="mt-3 text-lg font-bold tracking-tight">{user.display_name}</h2>
          <p className="text-sm text-muted-foreground">@{user.username}</p>
          <div className="mt-2 flex items-center gap-2">
            {user.is_online ? (
              <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-500 font-medium">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"/> Online
              </span>
            ) : user.last_seen ? (
              <span className="text-xs text-muted-foreground">Last seen {new Date(user.last_seen).toLocaleString()}</span>
            ) : null}
          </div>

          {/* Photo actions */}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={uploading} onClick={() => avatarInputRef.current?.click()} className="flex items-center gap-1.5 text-sm px-4 rounded-full bg-primary text-primary-foreground font-medium transition active:scale-95 min-h-[44px] disabled:opacity-60 hover:bg-primary/90">
              <Camera className="w-4 h-4"/> {uploading ? 'Uploading…' : user.avatar_url ? 'Change photo' : 'Upload photo'}
            </button>
            {avatarSrc && (
              <button onClick={()=> setShowPreview(true)} className="flex items-center gap-1.5 text-sm px-4 rounded-full bg-muted hover:bg-accent border transition min-h-[44px]" aria-label="Preview photo">
                <Eye className="w-3.5 h-3.5"/> View
              </button>
            )}
            {user.avatar_url && (
              <button onClick={handleRemove} disabled={removing} className="flex items-center gap-1.5 text-sm px-4 rounded-full bg-muted hover:bg-destructive/10 hover:text-destructive border transition disabled:opacity-50 min-h-[44px]">
                <Trash2 className="w-3.5 h-3.5"/> {removing?'Removing...':'Remove'}
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Photos are stored securely and sync across your devices.</p>
          {(() => {
            const xp = totalXp()
            const { level, into, need } = levelFor(xp)
            const pct = Math.min(100, Math.round((into / Math.max(need, 1)) * 100))
            return (
              <div className="mt-3 w-full rounded-2xl border bg-muted/40 p-3.5">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">🔥 Level {level}</p>
                  <p className="text-[11px] text-muted-foreground">{xp} XP • {sentCount()} sent</p>
                </div>
                <div className="mt-2 h-2 rounded-full bg-muted overflow-hidden">
                  <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                </div>
                <p className="text-[11px] text-muted-foreground mt-1.5">{need - into} XP to Level {level + 1} — keep chatting!</p>
              </div>
            )
          })()}
        </div>

        {/* Editable info card */}
        <div className="px-6 mt-5">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Profile info</p>
          <div className="rounded-2xl border bg-muted/40 p-4 space-y-4">
            <div>
              <label htmlFor="profile-display-name" className="text-xs font-medium text-muted-foreground">Display Name</label>
              <input id="profile-display-name" value={displayName} onChange={e=>setDisplayName(e.target.value)} maxLength={100} className="w-full mt-1 px-3 py-2.5 rounded-xl bg-background border border-transparent focus:border-primary outline-none text-sm transition" />
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="profile-about" className="text-xs font-medium text-muted-foreground">About</label>
                <span className="text-[11px] text-muted-foreground">{about.length}/{ABOUT_MAX}</span>
              </div>
              <textarea id="profile-about" value={about} onChange={e=>setAbout(e.target.value.slice(0, ABOUT_MAX))} rows={3} className="w-full mt-1 px-3 py-2.5 rounded-xl bg-background border border-transparent focus:border-primary outline-none text-sm resize-none" placeholder="Hey there! I'm using Kryzen." />
            </div>
            <div>
              <label htmlFor="profile-email" className="text-xs font-medium text-muted-foreground">Email</label>
              <div className="relative">
                <input id="profile-email" value={user.email||''} disabled className="w-full mt-1 px-3 py-2.5 rounded-xl bg-muted text-sm opacity-60 pr-9" />
                {verified && <BadgeCheck className="w-4 h-4 text-primary absolute right-3 top-1/2 -translate-y-1/2" aria-label="Verified email" />}
              </div>
            </div>
          </div>
        </div>

        {/* QR card */}
        <div className="px-6 mt-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Share</p>
          <button aria-expanded={showQR} onClick={()=> setShowQR(!showQR)} className="w-full flex items-center justify-between px-4 py-3 rounded-2xl border bg-muted/40 hover:bg-muted transition min-h-[52px]">
            <span className="flex items-center gap-2 text-sm font-medium"><QrCode className="w-4 h-4" /> Share QR Code</span>
            <span className="text-xs text-muted-foreground">{showQR ? 'Hide' : 'Show'}</span>
          </button>
          {showQR && (
            <div className="mt-2 rounded-2xl border p-4">
              <QRProfile username={user.username} displayName={user.display_name} />
            </div>
          )}
        </div>

        <div className="px-6 mt-4 text-xs text-muted-foreground text-center">
          Joined {user.created_at ? new Date(user.created_at).toLocaleDateString() : 'recently'}
        </div>

        {/* Danger zone */}
        <div className="px-6 mt-4">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">Account</p>
          <button onClick={handleLogout} className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl font-medium bg-destructive/10 border border-destructive/20 text-destructive hover:bg-destructive/20 transition active:scale-[0.98] min-h-[48px]">
            <LogOut className="w-4 h-4"/> Log out
          </button>
        </div>
      </div>

      {/* Save bar footer */}
      <div className="shrink-0 px-6 py-3 border-t bg-card">
        {msg && <p role="status" aria-live="polite" className="text-sm text-center py-2 px-3 mb-2 rounded-lg bg-muted animate-slideUp">{msg}</p>}
        <button onClick={handleSave} disabled={saving || !dirty} className="w-full min-h-[48px] rounded-xl bg-primary text-primary-foreground font-medium hover:bg-primary/90 disabled:opacity-40 shadow-sm active:scale-[0.98] transition">{saving?'Saving...':'Save changes'}</button>
      </div>

      {showPreview && avatarSrc && (
        <div className="fixed inset-0 z-[90] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={()=> setShowPreview(false)}>
          <div ref={previewRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="photo-preview-title" className="relative bg-card rounded-2xl overflow-hidden shadow-2xl max-w-sm w-full max-h-[90vh] overflow-y-auto" onClick={e=> e.stopPropagation()}>
            <div className="p-3 border-b flex items-center justify-between">
              <h2 id="photo-preview-title" className="text-base font-semibold">Photo preview</h2>
              <button aria-label="Close photo preview" onClick={()=> setShowPreview(false)} className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-muted"><X className="w-4 h-4"/></button>
            </div>
            <div className="p-4 flex items-center justify-center bg-muted/30">
              <img src={avatarSrc} alt="Your profile photo" className={`max-h-[360px] w-auto rounded-xl shadow ${fit==='cover'?'object-cover':'object-contain'}`} />
            </div>
            <div className="p-3 flex gap-2 border-t bg-card">
              <button onClick={()=> setFit(f=> f==='cover'?'contain':'cover')} className="flex-1 min-h-[44px] rounded-xl bg-muted text-sm">Toggle fit ({fit})</button>
              <button onClick={()=> setShowPreview(false)} className="flex-1 min-h-[44px] rounded-xl bg-primary text-primary-foreground text-sm font-medium">Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
