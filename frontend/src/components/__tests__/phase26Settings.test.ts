import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { categoryAllowed, inQuietHours, type NotifPrefs } from '../../utils/quietHours'

const base: NotifPrefs = {
  is_muted: false,
  message_notifications: true,
  notif_groups: true,
  notif_channels: true,
  notif_communities: true,
  notif_status: true,
  notif_calls: true,
  notif_mentions: true,
  quiet_hours_enabled: false,
  quiet_start: '22:00',
  quiet_end: '07:00',
}
const at = (h: number, m = 0) => new Date(2026, 11, 23, h, m)

describe('phase26 quiet hours + categories (client mirror of server rules)', () => {
  it('quiet window wraps midnight', () => {
    const p = { ...base, quiet_hours_enabled: true }
    expect(inQuietHours(p, at(23))).toBe(true)
    expect(inQuietHours(p, at(6, 30))).toBe(true)
    expect(inQuietHours(p, at(12))).toBe(false)
    expect(inQuietHours({ ...p, quiet_end: '22:00' }, at(22, 30))).toBe(false)
  })
  it('mention alerts with groups off; master/DND silence all', () => {
    expect(categoryAllowed({ ...base, notif_groups: false }, 'group', at(12))).toBe(false)
    expect(categoryAllowed({ ...base, notif_groups: false }, 'mention', at(12))).toBe(true)
    expect(categoryAllowed({ ...base, message_notifications: false }, 'mention', at(12))).toBe(false)
    expect(categoryAllowed({ ...base, is_muted: true }, 'call', at(12))).toBe(false)
  })
  it('quiet hours silence categories but calls still ring', () => {
    const p = { ...base, quiet_hours_enabled: true }
    expect(categoryAllowed(p, 'channel', at(23))).toBe(false)
    expect(categoryAllowed(p, 'call', at(23))).toBe(true)
    expect(categoryAllowed({ ...p, notif_calls: false }, 'call', at(12))).toBe(false)
  })
})

describe('phase26 settings wiring contracts', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
  it('new keys are server keys; typing moved to server', () => {
    const s = read('../../store/settings.ts')
    for (const k of ['typing_indicators', 'notif_groups', 'notif_mentions', 'quiet_hours_enabled', 'status_default_audience', 'data_saver']) {
      expect(s).toContain(`'${k}',`)
    }
    expect(s).toContain('high_contrast')
  })
  it('settings UI exposes categories, quiet hours, data saver, clear cache, high contrast, English language', () => {
    const shared = read('../settings/shared.tsx')
    expect(shared).toContain('QuietHoursRow')
    expect(shared).toContain('notif_communities')
    expect(shared).toContain("l.id === 'en'")
    expect(shared).not.toContain("label: 'Tamil'")
    const ws = read('../settings/WhatsAppSettings.tsx')
    expect(ws).toContain('by_conversation')
    expect(ws).toContain('Clear cache (keeps you signed in)')
    expect(ws).toContain('high_contrast')
    expect(ws).not.toMatch(/[\u0B80-\u0BFF]/)
    expect(ws).toContain('quiet hours')
  })
  it('consumers actually apply: bubble data saver, composer default audience, chat gating', () => {
    expect(read('../MessageBubble.tsx')).toContain('autoDownloadPref && !dataSaver')
    expect(read('../StatusPanel.tsx')).toContain('kb_setting_status_default_audience')
    expect(read('../../store/chat.ts')).toContain('categoryAllowed')
    expect(read('../../index.css')).toContain('data-high-contrast')
  })
})
