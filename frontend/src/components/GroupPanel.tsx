import { useEffect, useRef, useState } from 'react'
import { convApi, extendedApi, blockApi, groupInviteApi, uploadApi, santaApi, usersApi } from '../services/api'
import { Conversation } from '../types'
import { useAuthStore } from '../store/auth'
import { X, Users, UserPlus, Trash2, LogOut, FileDown, Eraser, Shield, Ban, Link2, Copy, RefreshCw, Check, Share2, Camera, Sparkles, MessageCircle, Phone, Video, Search, Flag, Image as ImageIcon } from 'lucide-react'
import { shareText } from '../utils/share'
import { UserSearch } from './UserSearch'
import { AiArtDialog } from './AiArtDialog'
import { useNicknameStore } from '../utils/nicknames'
import { useToastStore } from '../store/toast'
import { ConfirmDialog } from './ConfirmDialog'
import { useProfileViewStore } from '../store/profileView'
import { formatLastSeen, initials, plural } from '../utils/format'
import { displayAbout } from '../utils/aboutText'
import { ReportDialog } from './ReportDialog'
import { DisappearingChips, InfoSection, MediaSummaryRow, MuteChips, QuickAction } from './chatInfoBits'

export function GroupPanel({ conversation, onClose, onUpdated, onCall, onSearch, onWallpaper }: {
  conversation: Conversation
  onClose: () => void
  onUpdated: () => void
  /** Phase 28: quick actions wired by ChatPage (handleCall / in-chat search / wallpaper picker). */
  onCall?: (type: 'voice' | 'video') => void
  onSearch?: () => void
  onWallpaper?: () => void
}) {
  const { user } = useAuthStore()
  const toast = useToastStore((s) => s.push)
  const [title, setTitle]=useState(conversation.title||'')
  const [desc, setDesc]=useState(conversation.description||'')
  const [showAdd, setShowAdd]=useState(false)
  const [msg, setMsg]=useState<string|null>(null)
  // 1-1 chats only: the other participant + block state.
  const members = conversation.members || []
  const otherMember = !conversation.is_group
    ? members.find(m=> m.user_id !== user?.id) ?? null
    : null
  const [blocked, setBlocked]=useState(false)
  // Phase 28: 1:1 hero profile (about/last-seen) + member search + report.
  const openProfile = useProfileViewStore((s) => s.openProfile)
  const [otherProfile, setOtherProfile]=useState<any | null>(null)
  const [memberQuery, setMemberQuery]=useState('')
  const [showReport, setShowReport]=useState(false)
  useEffect(()=>{
    setOtherProfile(null)
    setMemberQuery('')
    if (conversation.is_group || !otherMember?.username) return
    let live = true
    usersApi.getByUsername(otherMember.username)
      .then((r:any)=> { if (live && r?.success) setOtherProfile(r.data) })
      .catch(()=>{})
    return ()=> { live = false }
  }, [conversation.id])
  // Group invite link (managers only).
  const [inviteToken, setInviteToken]=useState<string|null|undefined>(undefined)
  const [inviteBusy, setInviteBusy]=useState(false)
  const [copied, setCopied]=useState(false)
  useEffect(()=>{
    if (!otherMember) { setBlocked(false); return }
    blockApi.list()
      .then((r:any)=> { if (r?.success) setBlocked((r.data || []).some((b:any)=> b.user_id === otherMember.user_id)) })
      .catch(()=>{})
  }, [conversation.id])

  const myRole = members.find(m=> m.user_id===user?.id)?.role
  const canManage = myRole==='owner' || myRole==='admin'
  const isOwner = myRole==='owner'
  const [announceOnly, setAnnounceOnly]=useState(!!conversation.only_admins_can_send)
  const [announceBusy, setAnnounceBusy]=useState(false)
  const SLOW_OPTIONS = [
    { id: 'off', label: 'Off', seconds: null as number | null },
    { id: '5s', label: '5s', seconds: 5 },
    { id: '10s', label: '10s', seconds: 10 },
    { id: '30s', label: '30s', seconds: 30 },
    { id: '1m', label: '1m', seconds: 60 },
    { id: '5m', label: '5m', seconds: 300 },
    { id: '15m', label: '15m', seconds: 900 },
    { id: '1h', label: '1h', seconds: 3600 },
  ]
  const [slowMode, setSlowMode]=useState<number|null>((conversation as any).slow_mode_seconds ?? null)
  const [slowBusy, setSlowBusy]=useState(false)
  const [petName, setPetName]=useState<string>((conversation as any).pet?.name ?? 'Puddi')
  const [petBusy, setPetBusy]=useState(false)
  const pet = (conversation as any).pet ?? null
  const photoRef = useRef<HTMLInputElement>(null)
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [showArt, setShowArt] = useState(false)
  const [nick, setNick] = useState(() => useNicknameStore.getState().get(conversation.id) || '')
  const [santa, setSanta] = useState<any | null>(null)
  const [santaBusy, setSantaBusy] = useState(false)
  const [budget, setBudget] = useState('')
  // Phase 18: every destructive/irreversible action goes through the
  // shared ConfirmDialog (named item, Cancel focused first, Escape
  // closes only it) instead of the native browser confirm.
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string
    body: string
    confirmLabel: string
    run: () => Promise<void>
  } | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const groupName = conversation.title || (conversation.is_group ? 'this group' : 'this chat')

  const loadSanta = async () => {
    if (!conversation.is_group) return
    try {
      const r = await santaApi.status(conversation.id)
      if (r?.success) setSanta(r.data)
    } catch {}
  }
  useEffect(() => { void loadSanta() }, [conversation.id])

  const handleDraw = () => {
    if (!canManage) return
    setPendingConfirm({
      title: 'Shuffle Secret Santa?',
      body: `Everyone in ${groupName} gets a secret DM with their match. Shuffling again replaces the current matches.`,
      confirmLabel: 'Shuffle matches',
      run: doDraw,
    })
  }
  const doDraw = async () => {
    setSantaBusy(true)
    try {
      const r = await santaApi.draw(conversation.id, budget.trim() || undefined)
      if (r?.success) {
        setSanta(r.data)
        setMsg(r.message || 'Draw complete — matches sent')
        onUpdated()
      } else setMsg(r?.message || 'Draw failed')
    } catch (e: any) { setMsg(e.response?.data?.detail || 'Draw failed') }
    finally { setSantaBusy(false) }
  }

  const handleReveal = () => {
    if (!canManage) return
    setPendingConfirm({
      title: 'Reveal all matches?',
      body: `Every Secret Santa match in ${groupName} becomes visible to the whole group. This cannot be undone.`,
      confirmLabel: 'Reveal matches',
      run: doReveal,
    })
  }
  const doReveal = async () => {
    setSantaBusy(true)
    try {
      const r = await santaApi.reveal(conversation.id)
      if (r?.success) {
        setSanta(null)
        setMsg('Matches revealed 🎅')
        onUpdated()
      } else setMsg(r?.message || 'Reveal failed')
    } catch (e: any) { setMsg(e.response?.data?.detail || 'Reveal failed') }
    finally { setSantaBusy(false) }
  }
  useEffect(() => {
    setNick(useNicknameStore.getState().get(conversation.id) || '')
  }, [conversation.id])

  const saveNick = () => {
    useNicknameStore.getState().set(conversation.id, nick)
    setMsg(nick.trim() ? `Nickname saved — only you see “${nick.trim()}”` : 'Nickname cleared')
  }

  const handleArtPick = async (url: string) => {
    if (!canManage) return
    setShowArt(false)
    setUploadingPhoto(true)
    try {
      const up = await convApi.updateGroup(conversation.id, { avatar_url: url })
      if (up.success) { setMsg('Group icon generated'); onUpdated() }
      else setMsg(up.message || 'Failed')
    } catch (err: any) { setMsg(err.response?.data?.message || 'Failed') }
    finally { setUploadingPhoto(false) }
  }

  const handlePhoto=async (e:React.ChangeEvent<HTMLInputElement>)=>{
    const file = e.target.files?.[0]
    if (!file || !canManage) return
    setUploadingPhoto(true)
    try {
      const res = await uploadApi.upload(file)
      if (res.success) {
        const att = res.data
        const url = att.cloudinary_url || `/api/uploads/file/${att.filename}`
        const up = await convApi.updateGroup(conversation.id, { avatar_url: url })
        if (up.success) { setMsg('Group photo updated'); onUpdated() }
      }
    } catch (err:any) { setMsg(err.response?.data?.message || 'Photo upload failed') }
    finally { setUploadingPhoto(false); if (photoRef.current) photoRef.current.value='' }
  }

  useEffect(()=>{
    if (!conversation.is_group || !canManage) { setInviteToken(undefined); return }
    groupInviteApi.get(conversation.id)
      .then((r:any)=> { if (r?.success) setInviteToken(r.data?.invite_token ?? null) })
      .catch(()=> setInviteToken(null))
  }, [conversation.id])

  const inviteLink = inviteToken ? `${window.location.origin}/join/${inviteToken}` : null
  const handleInviteNew=()=>{
    if (!canManage) return
    setPendingConfirm({
      title: inviteLink ? 'Create a new invite link?' : 'Create an invite link?',
      body: inviteLink
        ? `The current invite link for ${groupName} stops working immediately. Anyone with the new link can join.`
        : `Anyone with the link can join ${groupName} instantly.`,
      confirmLabel: inviteLink ? 'Create new link' : 'Create link',
      run: doInviteNew,
    })
  }
  const doInviteNew=async ()=>{
    setInviteBusy(true)
    try {
      const res = await groupInviteApi.create(conversation.id)
      if (res.success) { setInviteToken(res.data?.invite_token ?? null); setMsg('New invite link ready') }
    } catch (e:any) { setMsg(e.response?.data?.detail || 'Failed') }
    setInviteBusy(false)
  }
  const handleInviteCopy=async ()=>{
    if (!inviteLink) return
    try { await navigator.clipboard.writeText(inviteLink); setCopied(true); setTimeout(()=>setCopied(false), 2000) }
    catch { setMsg('Copy failed — long-press the link') }
  }
  const handleInviteShare=async ()=>{
    if (!inviteLink) return
    const r = await shareText(
      `Join ${conversation.title || 'my group'} on Kronizen`,
      `Come hang out with us on Kronizen Chat — one tap to join:\n${inviteLink}`,
    )
    if (r === 'shared') setMsg('Invite shared!')
    else if (r === 'copied') { setCopied(true); setTimeout(()=>setCopied(false), 2000) }
    else setMsg('Sharing not supported here — copy the link instead')
  }
  const handleInviteDisable=()=>{
    if (!canManage) return
    setPendingConfirm({
      title: 'Disable the invite link?',
      body: `The invite link for ${groupName} stops working. People who already joined stay in the group.`,
      confirmLabel: 'Disable link',
      run: doInviteDisable,
    })
  }
  const doInviteDisable=async ()=>{
    setInviteBusy(true)
    try {
      const res = await groupInviteApi.disable(conversation.id)
      if (res.success) { setInviteToken(null); setMsg('Invite link disabled') }
    } catch (e:any) { setMsg(e.response?.data?.detail || 'Failed') }
    setInviteBusy(false)
  }

  const handleUpdate=async ()=>{
    if (!canManage) return setMsg('Only admins can edit')
    try {
      const res = await convApi.updateGroup(conversation.id, { title, description: desc })
      if (res.success) { setMsg('Group updated'); onUpdated() }
    } catch (e:any) { setMsg(e.response?.data?.message||'Failed') }
  }

  const handleAdd=async (u:any)=>{
    if (!canManage) return setMsg('Only admins can add')
    try {
      const res = await convApi.addMembers(conversation.id, { user_ids: [u.id] })
      setMsg(res?.message || `Added ${u.username}`)
      onUpdated()
      setShowAdd(false)
    } catch (e:any) { setMsg(e.response?.data?.message||e.response?.data?.detail||'Failed to add') }
  }

  const handleRole=async (uid:number, role:'admin'|'member')=>{
    if (myRole!=='owner') return setMsg('Only the owner can change roles')
    try {
      await convApi.setMemberRole(conversation.id, uid, role)
      setMsg(role==='admin' ? 'Promoted to admin' : 'Demoted to member')
      onUpdated()
    } catch (e:any) { setMsg(e.response?.data?.message||'Failed') }
  }

  const handleAnnounceToggle=async ()=>{
    if (!canManage) return setMsg('Only admins can change this')
    setAnnounceBusy(true)
    try {
      const res = await convApi.updateGroup(conversation.id, { only_admins_can_send: !announceOnly })
      if (res.success) { setAnnounceOnly(!announceOnly); setMsg(!announceOnly ? 'Only admins can send now' : 'All members can send now'); onUpdated() }
    } catch (e:any) { setMsg(e.response?.data?.message||'Failed') }
    finally { setAnnounceBusy(false) }
  }

  const handleSlowMode=async (seconds:number|null)=>{
    if (!canManage) return setMsg('Only admins can change this')
    setSlowBusy(true)
    try {
      const res = await convApi.updateGroup(conversation.id, { slow_mode_seconds: seconds ?? 0 })
      if (res.success) {
        setSlowMode(seconds)
        setMsg(seconds ? `Slow mode: 1 message per ${seconds >= 60 ? `${seconds/60}m` : `${seconds}s`}` : 'Slow mode off')
        onUpdated()
      } else setMsg(res.message || 'Failed')
    } catch (e:any) { setMsg(e.response?.data?.detail || e.response?.data?.message || 'Failed') }
    finally { setSlowBusy(false) }
  }

  const handlePetRename=async ()=>{
    if (!canManage) return setMsg('Only admins can name the pet')
    const name = petName.trim().slice(0, 30)
    if (!name) return setMsg('Give the pet a name first')
    setPetBusy(true)
    try {
      const res = await convApi.updateGroup(conversation.id, { pet_name: name })
      if (res.success) { setPetName(name); setMsg(`${name} it is!`); onUpdated() }
      else setMsg(res.message || 'Failed')
    } catch (e:any) { setMsg(e.response?.data?.detail || e.response?.data?.message || 'Failed') }
    finally { setPetBusy(false) }
  }

  const handleTransfer=(uid:number, name:string)=>{
    if (!isOwner) return setMsg('Only the owner can transfer ownership')
    setPendingConfirm({
      title: `Transfer ownership to ${name}?`,
      body: `${name} becomes the owner of ${groupName} and you become an admin. Only ${name} can transfer it back.`,
      confirmLabel: 'Transfer ownership',
      run: () => doTransfer(uid),
    })
  }
  const doTransfer=async (uid:number)=>{
    try {
      const res = await convApi.transferOwnership(conversation.id, uid)
      if (res.success) { setMsg('Ownership transferred'); onUpdated() }
    } catch (e:any) { setMsg(e.response?.data?.message||e.response?.data?.detail||'Failed') }
  }

  const handleRemove=(uid:number, name:string)=>{
    if (!canManage) return setMsg('Only admins can remove')
    setPendingConfirm({
      title: `Remove ${name}?`,
      body: `${name} will be removed from ${groupName} and will stop receiving its messages.`,
      confirmLabel: 'Remove member',
      run: () => doRemove(uid),
    })
  }
  const doRemove=async (uid:number)=>{
    try {
      await convApi.removeMember(conversation.id, uid)
      onUpdated()
    } catch (e:any) { setMsg(e.response?.data?.message||'Failed') }
  }

  const handleLeave=()=>{
    setPendingConfirm({
      title: `Leave ${groupName}?`,
      body: `You will stop receiving messages from ${groupName}. An admin would need to add you back.`,
      confirmLabel: 'Leave group',
      run: doLeave,
    })
  }
  const doLeave=async ()=>{
    try {
      await convApi.delete(conversation.id)
      onClose()
      window.location.reload()
    } catch (e:any) { setMsg(e.response?.data?.detail || 'Failed') }
  }


  const handleExport=async (fmt:'json'|'txt')=>{
    try {
      if (fmt==='txt') {
        const blob = await extendedApi.exportChat(conversation.id, 'txt') as Blob
        const url=URL.createObjectURL(blob)
        const a=document.createElement('a'); a.href=url; a.download=`kronizen-${conversation.id}.txt`; a.click(); URL.revokeObjectURL(url)
      } else {
        const res=await extendedApi.exportChat(conversation.id, 'json')
        const blob=new Blob([JSON.stringify(res.data, null, 2)], {type:'application/json'})
        const url=URL.createObjectURL(blob)
        const a=document.createElement('a'); a.href=url; a.download=`kronizen-${conversation.id}.json`; a.click(); URL.revokeObjectURL(url)
      }
      setMsg(`Exported as ${fmt.toUpperCase()}`)
    } catch { setMsg('Export failed') }
  }

  const handleClear=()=>{
    setPendingConfirm({
      title: `Clear chat with ${groupName}?`,
      body: 'Messages disappear from your view only. Other people keep their copies.',
      confirmLabel: 'Clear chat',
      run: doClear,
    })
  }
  const doClear=async ()=>{
    try {
      await extendedApi.clear(conversation.id)
      setMsg('Chat cleared for you')
      onUpdated()
    } catch (e:any) { setMsg('Clear failed') }
  }

  const handleBlockToggle=()=>{
    if (!otherMember) return
    if (!blocked) {
      const name = otherMember.display_name || otherMember.username
      setPendingConfirm({
        title: `Block ${name}?`,
        body: `You and ${name} won't exchange messages until you unblock them.`,
        confirmLabel: `Block ${name}`,
        run: doBlockToggle,
      })
      return
    }
    void doBlockToggle()
  }
  const doBlockToggle=async ()=>{
    if (!otherMember) return
    const verb = blocked ? 'unblock' : 'block'
    try {
      if (blocked) await blockApi.unblock(otherMember.user_id)
      else await blockApi.block(otherMember.user_id)
      setBlocked(!blocked)
      setMsg(blocked ? 'Contact unblocked' : 'Contact blocked')
      onUpdated()
    } catch (e:any) { setMsg(e.response?.data?.detail || `Could not ${verb}`) }
  }

  const isGroup = conversation.is_group
  const otherName = otherMember?.display_name || conversation.title || 'Contact'
  const heroName = isGroup ? (conversation.title || 'Group') : otherName
  const roleLabel = myRole === 'owner' ? "You're the owner" : myRole === 'admin' ? "You're an admin" : "You're a member"
  const filteredMembers = members.filter(m => {
    const q = memberQuery.trim().toLowerCase()
    if (!q) return true
    return (m.display_name || '').toLowerCase().includes(q) || (m.username || '').toLowerCase().includes(q)
  })
  return (
    <div className="kz29-panel h-full flex flex-col overflow-hidden">
      <div className="kz29-header flex items-center justify-between px-4 py-2 shrink-0">
        <h2 className="kz29-title"><Users className="w-4 h-4" aria-hidden="true"/> {isGroup ? 'Group Info' : 'Contact Info'}</h2>
        <button aria-label={isGroup ? 'Close group info' : 'Close contact info'} title="Close" onClick={onClose} className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-muted"><X className="w-5 h-5"/></button>
      </div>
      {msg && <p role="status" aria-live="polite" style={{ minHeight: 44 }} className="kz29-chip kz29-chip-gold justify-center mx-4 mt-3 px-3 py-2 text-sm text-center shrink-0">{msg}</p>}
      <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 pb-24 space-y-4">
        {/* ── Hero ── */}
        <div className="kz29-hero flex flex-col items-center">
          <div className="relative">
            {isGroup ? (
              <div className="kz29-avatar-ring w-24 h-24 overflow-hidden kryzen-accent-gradient flex items-center justify-center text-white text-3xl font-bold">
                {conversation.avatar_url
                  ? <img src={conversation.avatar_url} alt="" className="w-full h-full object-cover"/>
                  : <Users className="w-10 h-10"/>}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => otherMember?.username && openProfile(otherMember.username)}
                aria-label={`View ${otherName}'s profile`}
                className="kz29-avatar-ring block w-24 h-24 overflow-hidden kryzen-accent-gradient text-white flex items-center justify-center text-3xl font-bold transition active:scale-95"
              >
                {(otherProfile?.avatar_url || otherMember?.avatar_url || conversation.avatar_url)
                  ? <img src={otherProfile?.avatar_url || otherMember?.avatar_url || conversation.avatar_url} alt="" className="w-full h-full object-cover"/>
                  : initials(otherName)}
              </button>
            )}
            {isGroup && canManage && (
              <>
                <button type="button" disabled={uploadingPhoto} onClick={() => photoRef.current?.click()} className="absolute -bottom-1 -right-1 w-11 h-11 rounded-full bg-primary text-primary-foreground flex items-center justify-center shadow-md ring-2 ring-card transition active:scale-95 disabled:opacity-60 hover:bg-primary/90" aria-label="Change group photo" title="Change group photo">
                  <Camera className="w-4 h-4"/>
                </button>
                <input ref={photoRef} type="file" className="hidden" accept="image/*" onChange={handlePhoto} disabled={uploadingPhoto} aria-hidden="true" tabIndex={-1} />
              </>
            )}
            {isGroup && canManage && (
              <button
                onClick={() => setShowArt(true)}
                className="absolute -bottom-1 -left-1 w-11 h-11 rounded-full bg-card border border-border flex items-center justify-center shadow-md transition active:scale-95 hover:bg-muted"
                aria-label="Generate group icon with AI"
                title="Generate icon with AI"
              >
                <Sparkles className="w-4 h-4 text-primary" />
              </button>
            )}
          </div>
          <p className="text-2xl font-bold tracking-tight mt-3 break-words max-w-full">{heroName}</p>
          {isGroup ? (
            <>
              {conversation.description && <p className="kz29-card text-sm text-muted-foreground mt-3 w-full max-w-md break-words">{conversation.description}</p>}
              <div className="flex flex-wrap items-center justify-center gap-2 mt-3 max-w-full">
                <span className="kz29-chip">{plural(members.length, 'member')}</span>
                <span className="kz29-chip kz29-chip-gold">{roleLabel} {myRole==='owner' && <Shield className="w-3.5 h-3.5" aria-hidden="true"/>}</span>
              </div>
            </>
          ) : (
            <>
              {otherMember?.username && <p className="kz29-chip kz29-chip-gold mt-1.5 max-w-full break-all">@{otherMember.username}</p>}
              <p className={`kz29-chip mt-2 ${(otherProfile?.is_online ?? otherMember?.is_online) ? 'text-emerald-500' : 'text-muted-foreground'}`}>
                <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${(otherProfile?.is_online ?? otherMember?.is_online) ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground/50'}`} />
                {formatLastSeen(otherProfile?.last_seen ?? otherMember?.last_seen, otherProfile?.is_online ?? otherMember?.is_online)}
              </p>
              {otherProfile?.status_message && (
                <p className="kz29-chip mt-2 px-3 py-1.5 text-sm max-w-full break-words text-center">{otherProfile.status_message}</p>
              )}
              {otherProfile?.about && <p className="kz29-card text-sm mt-3 w-full max-w-md break-words">{displayAbout(otherProfile.about)}</p>}
              {otherMember?.username && (
                <button type="button" onClick={() => openProfile(otherMember.username)} className="kz29-cta mt-3 px-6 text-sm">
                  View profile
                </button>
              )}
            </>
          )}
        </div>

        {/* ── Quick actions ── */}
        <div className="kz29-quick" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(56px, 1fr))' }}>
          <QuickAction label="Message" icon={<MessageCircle className="w-5 h-5 text-primary" aria-hidden="true"/>} onClick={onClose} />
          {onCall && <QuickAction label="Voice" icon={<Phone className="w-5 h-5 text-primary" aria-hidden="true"/>} onClick={() => onCall('voice')} />}
          {onCall && <QuickAction label="Video" icon={<Video className="w-5 h-5 text-primary" aria-hidden="true"/>} onClick={() => onCall('video')} />}
          {onSearch && <QuickAction label="Search" icon={<Search className="w-5 h-5 text-primary" aria-hidden="true"/>} onClick={onSearch} />}
        </div>

        {/* ── Media, links, docs ── */}
        <InfoSection title="Media, links and docs">
          <MediaSummaryRow conversationId={conversation.id} />
        </InfoSection>

        {/* ── Notifications (timed mute) + disappearing + wallpaper ── */}
        <InfoSection>
          <MuteChips
            conversationId={conversation.id}
            isMuted={conversation.is_muted}
            mutedUntil={conversation.muted_until}
            onChanged={onUpdated}
            onError={setMsg}
          />
          <div className="kz29-menu-sep" aria-hidden="true" />
          <DisappearingChips
            conversationId={conversation.id}
            seconds={conversation.disappearing_seconds}
            onChanged={onUpdated}
            onError={setMsg}
          />
          {onWallpaper && (
            <>
              <div className="kz29-menu-sep" aria-hidden="true" />
              <button type="button" onClick={onWallpaper} className="kz29-row">
                <span className="kz29-icon-tile" aria-hidden="true"><ImageIcon aria-hidden="true"/></span>
                <span className="flex-1">
                  <span className="block text-sm font-medium">Chat wallpaper</span>
                  <span className="block text-xs text-muted-foreground">Background and accent for this chat only</span>
                </span>
              </button>
            </>
          )}
        </InfoSection>

        {/* ── Nickname ── */}
        <InfoSection title="Nickname">
          <p className="text-[11px] text-muted-foreground -mt-2">Only you see this name for this chat.</p>
          <div className="flex gap-2">
            <input aria-label="Nickname for this chat"
              value={nick}
              onChange={e=>setNick(e.target.value)}
              placeholder={heroName}
              maxLength={60}
              onKeyDown={e => { if (e.key === 'Enter') saveNick() }}
              className="kz29-input flex-1 min-w-0 px-3 text-base"
            />
            <button onClick={saveNick} className="kz29-cta px-5 text-sm shrink-0">Save</button>
          </div>
          <p className="text-[11px] text-muted-foreground">Empty + Save clears it.</p>
        </InfoSection>

        {/* ── Group-only: edit, invite, permissions, slow mode, pet, santa ── */}
        {isGroup && (
          <InfoSection title="Group details">
            <div>
              <label htmlFor="group-name" className="text-xs font-medium">Group Name {!canManage && <span className="text-muted-foreground">(read-only)</span>}</label>
              <input id="group-name" value={title} onChange={e=>setTitle(e.target.value)} disabled={!canManage} className="kz29-input w-full mt-1 px-3 text-base disabled:opacity-60" />
            </div>
            <div>
              <label htmlFor="group-description" className="text-xs font-medium">Description</label>
              <textarea id="group-description" value={desc} onChange={e=>setDesc(e.target.value)} disabled={!canManage} rows={2} className="kz29-input w-full mt-1 px-3 py-2 text-base disabled:opacity-60" />
            </div>
            <button onClick={handleUpdate} disabled={!canManage} className="kz29-cta w-full text-sm">Save</button>
          </InfoSection>
        )}
        {isGroup && canManage && (
          <InfoSection title="Invite link">
            {inviteToken === undefined ? (
              <p role="status" aria-busy="true" className="kz29-skeleton px-3 py-3 text-xs text-muted-foreground">Loading…</p>
            ) : inviteLink ? (
              <>
                <p className="kz29-input flex items-center px-3 py-2.5 text-xs break-all select-all">{inviteLink}</p>
                <div className="flex gap-2 flex-wrap">
                  <button onClick={handleInviteCopy} disabled={inviteBusy} className="kz29-cta flex-1 px-3 text-sm flex items-center justify-center gap-1.5">{copied ? <Check className="w-4 h-4"/> : <Copy className="w-4 h-4"/>}{copied ? 'Copied!' : 'Copy link'}</button>
                  <button onClick={handleInviteShare} disabled={inviteBusy} title="Share invite to other apps" style={{ minHeight: 50 }} className="kz29-chip justify-center px-3 text-sm disabled:opacity-50"><Share2 className="w-4 h-4"/>Share</button>
                  <button onClick={handleInviteNew} disabled={inviteBusy} title="New link (old one stops working)" style={{ minHeight: 50 }} className="kz29-chip justify-center px-3 text-sm disabled:opacity-50"><RefreshCw className="w-4 h-4"/>New</button>
                  <button onClick={handleInviteDisable} disabled={inviteBusy} title="Disable invite link" style={{ minHeight: 50 }} className="kz29-chip kz29-danger justify-center px-3 text-sm text-destructive disabled:opacity-50">Off</button>
                </div>
                <p className="text-[11px] text-muted-foreground">Anyone with the link joins instantly. New link kills the old one.</p>
              </>
            ) : (
              <button onClick={handleInviteNew} disabled={inviteBusy} className="kz29-cta w-full text-sm flex items-center justify-center gap-1.5"><Link2 className="w-4 h-4"/>Create invite link</button>
            )}
          </InfoSection>
        )}
        {isGroup && (
          <InfoSection title="Send permissions">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground flex-1">{announceOnly ? 'Only admins can send (announcement mode)' : 'All members can send'}</p>
              <button onClick={handleAnnounceToggle} disabled={!canManage || announceBusy} style={{ minHeight: 44 }} className={`justify-center px-3 text-xs disabled:opacity-50 ${announceOnly ? 'kz29-chip kz29-chip-gold font-semibold' : 'kz29-chip'}`}>{announceBusy ? '…' : announceOnly ? 'Admins only: ON' : 'Admins only: OFF'}</button>
            </div>
            {!canManage && <p className="text-[11px] text-muted-foreground">Only admins can change this.</p>}
          </InfoSection>
        )}
        {isGroup && (
          <InfoSection title="⏳ Slow mode">
            <p className="text-xs text-muted-foreground">Spam control: members wait between messages. Admins are exempt.</p>
            <div className="flex flex-wrap gap-1.5">
              {SLOW_OPTIONS.map(o=>(
                <button key={o.id} onClick={()=>handleSlowMode(o.seconds)} disabled={!canManage || slowBusy} aria-pressed={(slowMode ?? null) === o.seconds}
                  style={{ minHeight: 44 }}
                  className={`px-4 text-sm font-medium transition active:scale-95 disabled:opacity-50 ${(slowMode ?? null) === o.seconds ? 'kz29-cta' : 'kz29-chip justify-center'}`}>
                  {o.label}
                </button>
              ))}
            </div>
            {!canManage && <p className="text-[11px] text-muted-foreground">Only admins can change this.</p>}
          </InfoSection>
        )}
        {isGroup && (
          <InfoSection title="🐣 Group Pet">
            <div className="flex items-center gap-3">
              <span className="kz29-avatar-ring w-14 h-14 shrink-0 flex items-center justify-center text-3xl" aria-hidden="true">{pet?.emoji || '🥚'}</span>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold truncate">{pet?.name || 'Puddi'} <span className="text-[11px] font-normal text-muted-foreground">· {pet?.stage || 'egg'}</span></p>
                <div className="kz29-bar mt-2" aria-hidden="true">
                  <i style={{ width: pet?.next_stage_xp ? `${Math.min(100, Math.round(((pet?.xp || 0) / pet.next_stage_xp) * 100))}%` : '100%' }} />
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">{pet?.xp || 0} XP{pet?.next_stage_xp ? ` · ${pet.next_stage_xp - (pet?.xp || 0)} to evolve` : ' · maxed out!'}</p>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">Every message feeds it +1 XP. Chat daily to evolve it — silence makes it sleepy.</p>
            {canManage && (
              <div className="flex gap-2">
                <input value={petName} onChange={e=>setPetName(e.target.value)} maxLength={30} placeholder="Pet name" aria-label="Pet name"
                  className="kz29-input flex-1 min-w-0 px-3 text-base" />
                <button onClick={handlePetRename} disabled={petBusy} className="kz29-cta px-5 text-sm shrink-0">Name</button>
              </div>
            )}
          </InfoSection>
        )}
        {isGroup && (
          <InfoSection title="🎅 Secret Santa">
            {santa ? (
              <>
                <p className="kz29-input flex items-center flex-wrap gap-x-1 px-3 py-2.5 text-xs">
                  {santa.player_count} players
                  {santa.budget ? ` • Budget: ${santa.budget}` : ''}
                  {santa.my_receiver_name ? (
                    <> • <span className="font-semibold">You gift {santa.my_receiver_name}</span> 🤫</>
                  ) : null}
                </p>
                {canManage && (
                  <button onClick={handleReveal} disabled={santaBusy} className="kz29-cta w-full text-sm">
                    {santaBusy ? 'Working…' : 'Reveal all matches'}
                  </button>
                )}
                {!canManage && !santa.my_receiver_name && (
                  <p className="text-[11px] text-muted-foreground">Check your DMs for your match.</p>
                )}
              </>
            ) : canManage ? (
              <>
                <input
                  value={budget}
                  onChange={e=>setBudget(e.target.value)}
                  placeholder="Budget (optional, e.g. ₹500)"
                  aria-label="Secret Santa budget"
                  maxLength={200}
                  className="kz29-input w-full px-3 text-base"
                />
                <button onClick={handleDraw} disabled={santaBusy} className="kz29-cta w-full text-sm">
                  {santaBusy ? 'Shuffling…' : 'Start draw'}
                </button>
                <p className="text-[11px] text-muted-foreground">Everyone gets a secret DM. Needs 3+ players.</p>
              </>
            ) : (
              <p className="kz29-empty text-xs text-muted-foreground" style={{ padding: '18px 16px' }}>No active draw — admins start it here.</p>
            )}
          </InfoSection>
        )}

        {/* ── Members (group only — never on a 1:1 contact page) ── */}
        {isGroup && (
          <InfoSection title={plural(members.length, 'member')}>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" aria-hidden="true"/>
                <input
                  aria-label="Search members"
                  value={memberQuery}
                  onChange={e=>setMemberQuery(e.target.value)}
                  placeholder="Search members"
                  className="kz29-input w-full pl-9 pr-3 text-base"
                />
              </div>
              {canManage && (
                <button onClick={()=>setShowAdd(!showAdd)} aria-label="Add member" title="Add member" className="kz29-cta w-[50px] h-[50px] shrink-0 flex items-center justify-center"><UserPlus className="w-5 h-5"/></button>
              )}
            </div>
            {showAdd && <div className="kz29-card overflow-hidden" style={{ padding: 8 }}><UserSearch onSelect={handleAdd}/></div>}
            <div className="kz29-list">
              {filteredMembers.length === 0 && (
                <p className="kz29-empty text-sm text-muted-foreground">No members match “{memberQuery.trim()}”.</p>
              )}
              {filteredMembers.map(m=> (
                <div key={m.user_id} className="kz29-row" style={{ padding: '6px 8px', gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => m.username && openProfile(m.username)}
                    aria-label={`View ${m.display_name}'s profile`}
                    className="flex items-center gap-3 flex-1 min-w-0 min-h-[52px] text-left rounded-xl px-1 py-1"
                  >
                    <span className="w-11 h-11 rounded-full kryzen-accent-gradient text-white flex items-center justify-center text-sm font-bold overflow-hidden shrink-0 ring-1 ring-white/15">
                      {m.avatar_url ? <img src={m.avatar_url} className="w-full h-full object-cover" alt=""/> : initials(m.display_name)}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-medium truncate">{m.display_name} {m.role==='owner' && <span className="kz29-chip kz29-chip-gold ml-1 align-middle" style={{ minHeight: 20, padding: '1px 7px', fontSize: 10 }}>OWNER</span>} {m.role==='admin' && <span className="kz29-chip ml-1 align-middle" style={{ minHeight: 20, padding: '1px 7px', fontSize: 10 }}>ADMIN</span>}</span>
                      <span className="block text-xs text-muted-foreground truncate">@{m.username} {m.is_online ? '• Online' : ''}</span>
                    </span>
                  </button>
                  {myRole==='owner' && m.role!=='owner' && m.user_id!==user?.id && (
                    <>
                      <button
                        onClick={()=>handleRole(m.user_id, m.role==='admin' ? 'member' : 'admin')}
                        className="w-11 h-11 shrink-0 flex items-center justify-center hover:bg-background rounded-full text-primary"
                        title={m.role==='admin' ? 'Demote to member' : 'Promote to admin'}
                        aria-label={m.role==='admin' ? `Demote ${m.display_name} to member` : `Promote ${m.display_name} to admin`}
                      >
                        <Shield className="w-5 h-5"/>
                      </button>
                      <button
                        onClick={()=>handleTransfer(m.user_id, m.display_name)}
                        style={{ minHeight: 44 }} className="kz29-chip kz29-chip-gold justify-center px-3 shrink-0 text-xs"
                        title="Transfer ownership to this member"
                      >
                        Transfer
                      </button>
                    </>
                  )}
                  {canManage && m.role!=='owner' && m.user_id!==user?.id && (
                    <button onClick={()=>handleRemove(m.user_id, m.display_name)} aria-label={`Remove ${m.display_name} from group`} title="Remove member" className="w-11 h-11 shrink-0 flex items-center justify-center hover:bg-background rounded-full text-destructive"><Trash2 className="w-5 h-5"/></button>
                  )}
                </div>
              ))}
            </div>
          </InfoSection>
        )}

        {/* ── Export ── */}
        <InfoSection title="Export chat">
          <div className="grid grid-cols-2 gap-2">
            <button onClick={()=> handleExport('json')} style={{ minHeight: 52 }} className="kz29-chip justify-center w-full text-sm"><FileDown className="w-4 h-4"/>Export JSON</button>
            <button onClick={()=> handleExport('txt')} style={{ minHeight: 52 }} className="kz29-chip justify-center w-full text-sm"><FileDown className="w-4 h-4"/>Export TXT</button>
          </div>
        </InfoSection>

        {/* ── Danger zone ── */}
        <section aria-label="Danger zone" className="kz29-card space-y-2">
          <h3 className="kz29-section">Danger zone</h3>
          <button onClick={handleClear} className="kz29-row kz29-danger text-destructive text-sm font-medium"><span className="kz29-icon-tile" aria-hidden="true"><Eraser aria-hidden="true"/></span>Clear chat</button>
          {!isGroup && otherMember && (
            <button aria-pressed={blocked} onClick={handleBlockToggle} className={`kz29-row text-sm font-medium ${blocked ? '' : 'kz29-danger text-destructive'}`}>
              <span className="kz29-icon-tile" aria-hidden="true"><Ban aria-hidden="true"/></span>{blocked ? `Unblock ${otherName}` : `Block ${otherName}`}
            </button>
          )}
          <button onClick={() => setShowReport(true)} className="kz29-row text-sm font-medium">
            <span className="kz29-icon-tile" aria-hidden="true"><Flag aria-hidden="true"/></span>{isGroup ? 'Report group' : `Report ${otherName}`}
          </button>
          {isGroup && (
            <button onClick={handleLeave} className="w-full min-h-[52px] py-2 rounded-2xl bg-destructive text-destructive-foreground text-sm font-semibold flex items-center justify-center gap-2 shadow-lg transition active:scale-[0.98]"><LogOut className="w-4 h-4"/>Leave group</button>
          )}
        </section>
      </div>
      {pendingConfirm && (
        <ConfirmDialog
          title={pendingConfirm.title}
          body={pendingConfirm.body}
          confirmLabel={pendingConfirm.confirmLabel}
          busy={confirmBusy}
          onCancel={() => { if (!confirmBusy) setPendingConfirm(null) }}
          onConfirm={async () => {
            setConfirmBusy(true)
            try { await pendingConfirm.run() }
            finally { setConfirmBusy(false); setPendingConfirm(null) }
          }}
        />
      )}
      {showReport && (isGroup ? (
        <ReportDialog targetType="conversation" targetId={conversation.id} title={`Report ${heroName}`} onClose={() => setShowReport(false)} />
      ) : otherMember ? (
        <ReportDialog targetType="user" targetId={otherMember.user_id} title={`Report ${otherName}`} onClose={() => setShowReport(false)} />
      ) : null)}
      {showArt && (
        <AiArtDialog cta="Set icon" onClose={() => setShowArt(false)} onPick={handleArtPick} />
      )}
    </div>
  )
}
