import { useState, useEffect } from 'react'
import { privacyApi } from '../services/api'
import { useSettingsStore } from '../store/settings'

interface PrivacySettings {
  last_seen_visible: string
  online_status_visible: string
  read_receipts: boolean
  profile_visibility: string
  status_visibility: string
  who_can_contact: string
  notification_previews: boolean
  silence_unknown_callers: boolean
  group_add_privacy: string
  profile_photo_visibility: string | null
  about_visibility: string | null
  typing_indicators: boolean
  status_default_audience: string
}

export default function PrivacyCenter() {
  const [settings, setSettings] = useState<PrivacySettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    setLoading(true); setError(null)
    privacyApi.get()
      .then(r => { if (r?.success && r.data) setSettings(r.data); else setError('Privacy settings could not be loaded.') })
      .catch(() => setError('Privacy settings could not be loaded.'))
      .finally(() => setLoading(false))
  }
  useEffect(load, [])

  const update = async (key: string, value: any) => {
    if (!settings) return
    const previous = settings
    setSettings({ ...settings, [key]: value })
    setSaving(true); setError(null)
    try {
      const r: any = await privacyApi.update({ [key]: value })
      if (r && r.success === false) throw new Error(r.message || 'save failed')
      // Phase 49: keep the shared Settings store in step — the same
      // keys are controlled elsewhere in Settings and must not go stale.
      const sharedKeys = [
        'last_seen_visible', 'online_status_visible', 'read_receipts',
        'notification_previews', 'silence_unknown_callers', 'group_add_privacy',
        'profile_photo_visibility', 'about_visibility', 'typing_indicators',
        'status_default_audience',
      ]
      if (sharedKeys.includes(key)) {
        useSettingsStore.getState().syncFromServer({ [key]: value } as any)
      }
    } catch {
      setSettings(previous)
      setError('That privacy choice could not be saved. It has been put back.')
    } finally { setSaving(false) }
  }

  if (loading) return <div role="status" className="p-4 text-sm text-muted-foreground">Loading privacy settings…</div>
  if (!settings) return (
    <div className="settings-inline-state">
      <p>{error || 'Privacy settings could not be loaded.'}</p>
      <button type="button" onClick={load}>Try again</button>
    </div>
  )

  const Select = ({ label, value, options, onChange }: { label: string; value: string; options: { v: string; l: string }[]; onChange: (v: string) => void }) => (
    <div className="flex items-center justify-between py-2">
      <span className="text-sm">{label}</span>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} className="input text-base min-h-[44px] px-2 w-40 max-w-[55%]">
        {options.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </div>
  )

  const Toggle = ({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) => (
    <div className="flex items-center justify-between py-2">
      <span className="text-sm">{label}</span>
      <button role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)} className="w-12 h-11 min-h-[44px] rounded-full relative shrink-0">
        <span aria-hidden="true" className={`absolute left-1 right-1 top-1/2 -translate-y-1/2 h-6 rounded-full transition-colors ${value ? 'bg-primary' : 'bg-gray-500'}`} />
        <span aria-hidden="true" className={`absolute top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white shadow transition-all ${value ? 'left-6' : 'left-1.5'}`} />
      </button>
    </div>
  )

  const visOpts = [{ v: 'everyone', l: 'Everyone' }, { v: 'contacts', l: 'Contacts' }, { v: 'nobody', l: 'Nobody' }]

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-sm">Privacy Center</h3>
        {saving && <span role="status" className="text-xs text-muted-foreground">Saving…</span>}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">Everyone means any Kronizen user. Contacts means people you chat with. Nobody hides it from everyone.</p>
      <div className="space-y-1 divide-y divide-[var(--border)]">
        <Select label="Last seen" value={settings.last_seen_visible} options={visOpts} onChange={v => update('last_seen_visible', v)} />
        <Select label="Online status" value={settings.online_status_visible} options={visOpts} onChange={v => update('online_status_visible', v)} />
        <Toggle label="Read receipts" value={settings.read_receipts} onChange={v => update('read_receipts', v)} />
        <Select label="Profile visibility" value={settings.profile_visibility} options={visOpts} onChange={v => update('profile_visibility', v)} />
        <Select label="Profile photo" value={settings.profile_photo_visibility || settings.profile_visibility} options={visOpts} onChange={v => update('profile_photo_visibility', v)} />
        <Select label="About" value={settings.about_visibility || settings.profile_visibility} options={visOpts} onChange={v => update('about_visibility', v)} />
        <Toggle label="Typing indicators" value={settings.typing_indicators !== false} onChange={v => update('typing_indicators', v)} />
        <Select label="Status default audience" value={settings.status_default_audience || 'contacts'} options={[{ v: 'contacts', l: 'My contacts' }, { v: 'close_friends', l: 'Close Friends' }, { v: 'selected', l: 'Selected people' }, { v: 'nobody', l: 'Only me' }]} onChange={v => update('status_default_audience', v)} />
        <p className="text-xs text-muted-foreground py-2">Status audience is chosen for each status when you post it.</p>
        <Select label="Who can contact you" value={settings.who_can_contact} options={visOpts} onChange={v => update('who_can_contact', v)} />
        <Select label="Who can add you to groups" value={settings.group_add_privacy || 'everyone'} options={visOpts} onChange={v => update('group_add_privacy', v)} />
        <Toggle label="Notification previews" value={settings.notification_previews} onChange={v => update('notification_previews', v)} />
        <Toggle label="Silence unknown callers" value={!!settings.silence_unknown_callers} onChange={v => update('silence_unknown_callers', v)} />
      </div>
    </div>
  )
}
