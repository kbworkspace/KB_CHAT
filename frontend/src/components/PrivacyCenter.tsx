import { useState, useEffect } from 'react'
import { privacyApi } from '../services/api'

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
}

export default function PrivacyCenter() {
  const [settings, setSettings] = useState<PrivacySettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    privacyApi.get().then(r => { setSettings(r.data); setLoading(false) }).catch(() => setLoading(false))
  }, [])

  const update = async (key: string, value: any) => {
    if (!settings) return
    const updated = { ...settings, [key]: value }
    setSettings(updated)
    setSaving(true)
    try { await privacyApi.update({ [key]: value }) } catch {}
    setSaving(false)
  }

  if (loading) return <div className="p-4 text-sm text-muted-foreground">Loading...</div>
  if (!settings) return <div className="p-4 text-sm text-muted-foreground">Failed to load</div>

  const Select = ({ label, value, options, onChange }: { label: string; value: string; options: { v: string; l: string }[]; onChange: (v: string) => void }) => (
    <div className="flex items-center justify-between py-2">
      <span className="text-sm">{label}</span>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} className="input text-sm min-h-[40px] px-2 w-36">
        {options.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
      </select>
    </div>
  )

  const Toggle = ({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) => (
    <div className="flex items-center justify-between py-2">
      <span className="text-sm">{label}</span>
      <button role="switch" aria-checked={value} aria-label={label} onClick={() => onChange(!value)} className="w-12 h-10 rounded-full relative shrink-0">
        <span aria-hidden="true" className={`absolute left-1 right-1 top-1/2 -translate-y-1/2 h-6 rounded-full transition-colors ${value ? 'bg-[var(--primary)]' : 'bg-gray-500'}`} />
        <span aria-hidden="true" className={`absolute top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white shadow transition-all ${value ? 'left-6' : 'left-1.5'}`} />
      </button>
    </div>
  )

  const visOpts = [{ v: 'everyone', l: 'Everyone' }, { v: 'contacts', l: 'Contacts' }, { v: 'nobody', l: 'Nobody' }]

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-sm">Privacy Center</h3>
        {saving && <span className="text-xs text-muted-foreground">Saving...</span>}
      </div>
      <div className="space-y-1 divide-y divide-[var(--border)]">
        <Select label="Last Seen" value={settings.last_seen_visible} options={visOpts} onChange={v => update('last_seen_visible', v)} />
        <Select label="Online Status" value={settings.online_status_visible} options={visOpts} onChange={v => update('online_status_visible', v)} />
        <Toggle label="Read Receipts" value={settings.read_receipts} onChange={v => update('read_receipts', v)} />
        <Select label="Profile Visibility" value={settings.profile_visibility} options={visOpts} onChange={v => update('profile_visibility', v)} />
        <Select label="Status Visibility" value={settings.status_visibility} options={visOpts} onChange={v => update('status_visibility', v)} />
        <Select label="Who Can Contact" value={settings.who_can_contact} options={visOpts} onChange={v => update('who_can_contact', v)} />
        <Select label="Who Can Add to Groups" value={settings.group_add_privacy || 'everyone'} options={visOpts} onChange={v => update('group_add_privacy', v)} />
        <Toggle label="Notification Previews" value={settings.notification_previews} onChange={v => update('notification_previews', v)} />
        <Toggle label="Silence Unknown Callers" value={!!settings.silence_unknown_callers} onChange={v => update('silence_unknown_callers', v)} />
      </div>
    </div>
  )
}
