import { useEffect, useRef, useState } from 'react'
import { useAuthStore } from '../store/auth'
import { uploadApi, usersApi } from '../services/api'
import { Camera, Link2, Trash2, Eye, BadgeCheck, LogOut } from 'lucide-react'
import { PanelHeader, CloseButton, DialogHeader } from './PanelHeader'
import { ConfirmDialog } from './ConfirmDialog'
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
  // Phase 30: vertical photo position (object-position). The backend
  // stores only the photo URL, so this is saved on THIS device only
  // (localStorage, per user) and labelled as such in the preview;
  // everyone else sees the standard centered crop.
  const [photoPosY, setPhotoPosY]=useState<number>(()=>{
    try{ const v=Number(localStorage.getItem(`kronizen:avatar-pos:${user?.id ?? 'me'}`)); return Number.isFinite(v)&&v>=0&&v<=100?v:50 }catch{ return 50 }
  })
  const updatePhotoPosY=(v:number)=>{
    setPhotoPosY(v)
    try{ localStorage.setItem(`kronizen:avatar-pos:${user?.id ?? 'me'}`, String(v)) }catch{}
  }
  const [removing, setRemoving]=useState(false)
  const [confirm, setConfirm]=useState<'remove-photo'|'logout'|null>(null)
  const [loggingOut, setLoggingOut]=useState(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  useEscapeKey(() => setShowPreview(false), showPreview)
  useFocusTrap(previewRef, showPreview)

  const handleSave=async ()=>{
    if (!displayName.trim()) { setMsg('Display name is required'); return }
    setSaving(true)
    setMsg(null)
    try {
      const res = await usersApi.updateMe({ display_name: displayName.trim(), about: about.trim() })
      if (res.success && res.data) {
        setUser(res.data)
        setDisplayName(res.data.display_name || displayName.trim())
        setAbout(displayAbout(res.data.about))
        setMsg('Profile updated')
      } else {
        setMsg(res.message || 'Profile could not be saved')
      }
    } catch (e:any) {
      setMsg(e.response?.data?.detail || e.response?.data?.message || 'Profile could not be saved')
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
      if (res.success && res.data?.avatar_url) {
        const updated = {...user!, avatar_url: res.data.avatar_url}
        setUser(updated as any)
        setBlobPreview(res.data.avatar_url)
        setMsg('Profile photo updated')
      } else {
        setBlobPreview(user?.avatar_url || null)
        setMsg(res.message || 'Photo could not be uploaded')
      }
    } catch (err:any) {
      setBlobPreview(user?.avatar_url || null)
      setMsg(err.response?.data?.detail || err.response?.data?.message || 'Photo could not be uploaded')
    } finally {
      setUploading(false)
      e.target.value=''
    }
  }

  const handleLogout=async ()=>{
    setLoggingOut(true)
    try {
      await logout()
      window.location.href='/login'
    } catch {
      setLoggingOut(false)
      setConfirm(null)
      setMsg('Log out failed. Try again.')
    }
  }

  const handleRemove=async ()=>{
    if (!user?.avatar_url) return
    setRemoving(true)
    try {
      const res = await usersApi.updateMe({ avatar_url: null })
      if (res.success && res.data) {
        setUser(res.data)
        setBlobPreview(null)
        setMsg('Profile photo removed')
        setConfirm(null)
      } else {
        setMsg(res.message || 'Photo could not be removed')
      }
    } catch (e:any) {
      setMsg(e.response?.data?.detail || e.response?.data?.message || 'Photo could not be removed')
    } finally { setRemoving(false) }
  }

  if (!user) return (
    <div className="kz29-panel h-full flex flex-col overflow-hidden" aria-busy="true">
      <PanelHeader className="kz29-header" heading="h2" title="Profile" actions={<CloseButton label="Close profile" onClick={onClose} />} />
      <div className="profile-skeleton" role="status" aria-label="Loading profile">
        <span className="profile-skeleton-avatar kz29-skeleton" style={{ borderRadius: 9999 }} /><span className="profile-skeleton-line wide kz29-skeleton" /><span className="profile-skeleton-line kz29-skeleton" /><span className="profile-skeleton-card kz29-skeleton" />
      </div>
    </div>
  )
  const avatarSrc = preview || user.avatar_url
  const dirty = displayName.trim() !== (user.display_name || '') || about.trim() !== displayAbout(user.about)
  const nameValid = displayName.trim().length > 0
  const verified = (user as any).email_verified
  return (
    <div className="profile-panel kz29-panel h-full flex flex-col overflow-hidden">
      <PanelHeader
        className="kz29-header"
        heading="h2"
        title="Profile"
        description={`@${user.username}`}
        actions={<CloseButton label="Close profile" onClick={onClose} />}
      />

      <div className="profile-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain">
        {/* Identity block below the cover */}
        <div className="profile-identity kz29-hero flex flex-col items-center text-center" style={{ width: 'calc(100% - 32px)', marginTop: 16 }}>
          <div className="relative w-fit kz29-avatar-ring">
            <div className="kryzen-avatar-material profile-avatar w-24 h-24 rounded-full overflow-hidden flex items-center justify-center text-white text-xl font-bold ring-2 ring-white/30">
              {avatarSrc ? <img src={avatarSrc} alt="" className="profile-avatar-img" style={{ objectPosition: `50% ${photoPosY}%` }} /> : initials(user.display_name)}
            </div>
            <button type="button" disabled={uploading} onClick={() => avatarInputRef.current?.click()} className="absolute bottom-0 right-0 w-11 h-11 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-md ring-2 ring-card transition active:scale-95 disabled:opacity-60 hover:bg-primary/90" aria-label="Change profile photo" title="Change profile photo">
              <Camera className="w-5 h-5"/>
            </button>
            <input ref={avatarInputRef} type="file" className="hidden" accept="image/*" onChange={handleAvatar} disabled={uploading} aria-hidden="true" tabIndex={-1} />
          </div>

          <h2 className="mt-3 text-2xl font-bold tracking-tight break-words max-w-full">{user.display_name}</h2>
          <p className="kz29-chip kz29-chip-gold mt-1.5 max-w-full break-all">@{user.username}</p>
          <div className="mt-2 flex items-center justify-center gap-2 max-w-full">
            {user.is_online ? (
              <span className="kz29-chip text-emerald-500">
                <span aria-hidden="true" className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"/> Online
              </span>
            ) : user.last_seen ? (
              <span className="kz29-chip text-muted-foreground break-words">Last seen {new Date(user.last_seen).toLocaleString()}</span>
            ) : null}
          </div>

          {/* Photo actions */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button type="button" disabled={uploading} onClick={() => avatarInputRef.current?.click()} className="kz29-cta flex items-center gap-1.5 text-sm px-5 transition active:scale-95">
              <Camera className="w-4 h-4"/> {uploading ? 'Uploading…' : user.avatar_url ? 'Change photo' : 'Upload photo'}
            </button>
            {avatarSrc && (
              <button onClick={()=> setShowPreview(true)} style={{ minHeight: 50 }} className="kz29-chip justify-center gap-1.5 text-sm px-4 transition active:scale-95" aria-label="Preview photo">
                <Eye className="w-3.5 h-3.5"/> View
              </button>
            )}
            {user.avatar_url && (
              <button type="button" onClick={() => setConfirm('remove-photo')} disabled={removing} style={{ minHeight: 50 }} className="kz29-chip kz29-danger justify-center gap-1.5 text-sm px-4 text-destructive transition active:scale-95 disabled:opacity-50">
                <Trash2 className="w-3.5 h-3.5"/> {removing?'Removing...':'Remove'}
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground">Your photo is saved to your Kronizen account.</p>
          {(() => {
            const xp = totalXp()
            const { level, into, need } = levelFor(xp)
            const pct = Math.min(100, Math.round((into / Math.max(need, 1)) * 100))
            return (
              <div className="kz29-card mt-4 w-full text-left">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">Level {level}</p>
                  <p className="text-[11px] text-muted-foreground">{xp} XP • {sentCount()} sent</p>
                </div>
                <div className="kz29-bar mt-2" aria-hidden="true">
                  <i style={{ width: `${pct}%` }} />
                </div>
                <p className="text-[11px] text-muted-foreground mt-1.5">{need - into} XP to Level {level + 1} — keep chatting!</p>
              </div>
            )
          })()}
        </div>

        {/* Editable info card */}
        <div className="profile-section-wrap">
          <h3 className="kz29-section">Profile info</h3>
          <div className="kz29-card space-y-4">
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="profile-display-name" className="text-xs font-medium text-muted-foreground">Display name</label>
                <span className="text-[11px] text-muted-foreground">{displayName.length}/100</span>
              </div>
              <input id="profile-display-name" value={displayName} onChange={e=>setDisplayName(e.target.value)} maxLength={100} aria-invalid={!nameValid} aria-describedby={!nameValid ? 'profile-name-error' : undefined} className="profile-field kz29-input" />
              {!nameValid && <p id="profile-name-error" className="mt-1 text-xs text-destructive">Display name is required.</p>}
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="profile-about" className="text-xs font-medium text-muted-foreground">About</label>
                <span className="text-[11px] text-muted-foreground">{about.length}/{ABOUT_MAX}</span>
              </div>
              <textarea id="profile-about" value={about} onChange={e=>setAbout(e.target.value.slice(0, ABOUT_MAX))} rows={3} className="profile-field kz29-input resize-none" placeholder="Hey there! I'm using Kronizen." />
            </div>
            <div>
              <label htmlFor="profile-email" className="text-xs font-medium text-muted-foreground">Email</label>
              <div className="relative">
                <input id="profile-email" value={user.email||''} disabled className="profile-field kz29-input opacity-70" style={{ paddingRight: 36 }} />
                {verified && <BadgeCheck className="w-4 h-4 text-primary absolute right-3 top-1/2 -translate-y-1/2" aria-label="Verified email" />}
              </div>
            </div>
          </div>
        </div>

        {/* QR card */}
        <div className="profile-section-wrap">
          <h3 className="kz29-section">Share</h3>
          <button aria-expanded={showQR} onClick={()=> setShowQR(!showQR)} className="kz29-card kz29-row">
            <span className="kz29-icon-tile" aria-hidden="true"><Link2 aria-hidden="true" /></span>
            <span className="flex-1 min-w-0 text-left text-sm font-medium">Share profile link</span>
            <span className="kz29-chip kz29-chip-gold shrink-0" style={{ minHeight: 28 }}>{showQR ? 'Hide' : 'Show'}</span>
          </button>
          {showQR && (
            <div className="kz29-card mt-2">
              <QRProfile username={user.username} displayName={user.display_name} />
            </div>
          )}
        </div>

        <div className="profile-section-wrap text-center">
          <span className="kz29-chip text-muted-foreground">Joined {user.created_at ? new Date(user.created_at).toLocaleDateString() : 'recently'}</span>
        </div>

        {/* Danger zone */}
        <div className="profile-section-wrap profile-danger">
          <h3 className="kz29-section">Account</h3>
          <button type="button" onClick={() => setConfirm('logout')} className="kz29-card kz29-row kz29-danger font-medium text-destructive">
            <span className="kz29-icon-tile" aria-hidden="true"><LogOut aria-hidden="true"/></span> Log out
          </button>
        </div>
      </div>

      {/* Save bar footer */}
      <div className="profile-savebar kz29-panel shrink-0 px-4 sm:px-6 py-3 border-t border-border">
        {msg && <p role="status" aria-live="polite" style={{ minHeight: 44 }} className="kz29-chip kz29-chip-gold justify-center w-full text-sm text-center py-2 px-3 mb-2 animate-slideUp">{msg}</p>}
        <button onClick={handleSave} disabled={saving || !dirty || !nameValid} className="kz29-cta w-full active:scale-[0.98] transition">{saving?'Saving…':dirty?'Save changes':'No changes to save'}</button>
      </div>

      {confirm === 'remove-photo' && (
        <ConfirmDialog
          title="Remove profile photo?"
          body="Your photo will be removed from your Kronizen account. Your initials will show instead."
          confirmLabel="Remove photo"
          busy={removing}
          onCancel={() => setConfirm(null)}
          onConfirm={handleRemove}
        />
      )}
      {confirm === 'logout' && (
        <ConfirmDialog
          title="Log out of Kronizen?"
          body="You will need to sign in again on this device. Your chats and account stay saved."
          confirmLabel="Log out"
          busy={loggingOut}
          onCancel={() => setConfirm(null)}
          onConfirm={handleLogout}
        />
      )}
      {showPreview && avatarSrc && (
        <div className="fixed inset-0 z-[90] bg-black/70 backdrop-blur-md flex items-center justify-center p-4" onClick={()=> setShowPreview(false)}>
          <div ref={previewRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="photo-preview-title" className="kz29-panel relative rounded-3xl overflow-hidden shadow-2xl ring-1 ring-white/15 max-w-sm w-full max-h-[90vh] overflow-y-auto" onClick={e=> e.stopPropagation()}>
            <div className="kz29-header p-3">
              <DialogHeader titleId="photo-preview-title" title="Photo preview" closeLabel="Close photo preview" onClose={() => setShowPreview(false)} />
            </div>
            <div className="p-4 flex items-center justify-center bg-muted/30">
              <div className="profile-photo-preview">
                <img src={avatarSrc} alt="Your profile photo" style={{ objectPosition: `50% ${photoPosY}%` }} />
              </div>
            </div>
            <div className="kz29-panel p-4 border-t border-border">
              <label htmlFor="profile-photo-pos" className="text-sm font-medium">Photo position</label>
              <input id="profile-photo-pos" type="range" min={0} max={100} step={1} value={photoPosY}
                onChange={e=> updatePhotoPosY(Number(e.target.value))}
                aria-label="Photo vertical position" className="profile-photo-pos" />
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-muted-foreground">Square crop, as your avatar shows. Position is saved on this device only — other people see the centered photo.</p>
                <button type="button" onClick={()=> updatePhotoPosY(50)} style={{ minHeight: 44 }} className="kz29-chip justify-center text-sm px-3 shrink-0">Center</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
