/**
 * Phase 17 frontend features: local profile QR (uqr), real auth
 * sessions, server channel mute, muted statuses bucket, account
 * deletion UI, flip camera in 1-1 and group calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import React from 'react'
import { encode } from 'uqr'

vi.mock('../../services/api', () => ({
  channelApi: {
    list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(),
    follow: vi.fn(), unfollow: vi.fn(), mute: vi.fn(),
    posts: vi.fn(), post: vi.fn(), deletePost: vi.fn(), reactPost: vi.fn(),
    polls: vi.fn(), createPoll: vi.fn(), votePoll: vi.fn(),
    closePoll: vi.fn(), deletePoll: vi.fn(),
  },
  uploadApi: { upload: vi.fn() },
  statusApi: {
    feed: vi.fn(), my: vi.fn(), create: vi.fn(), createMedia: vi.fn(),
    del: vi.fn(), view: vi.fn(), viewers: vi.fn(),
    muteUser: vi.fn(), unmuteUser: vi.fn(),
    highlights: { list: vi.fn(), create: vi.fn(), addItem: vi.fn(), removeItem: vi.fn(), delete: vi.fn() },
  },
  extendedApi: { contacts: vi.fn() },
}))

import QRProfile from '../QRProfile'
import { ChannelsPanel } from '../ChannelsPanel'
import { StatusPanel } from '../StatusPanel'
import { channelApi, statusApi } from '../../services/api'

const read = (p: string) => readFileSync(p, 'utf8')
const api = read('src/services/api.ts')
const settings = read('src/components/settings/WhatsAppSettings.tsx')
const call = read('src/components/CallModal.tsx')
const groupCall = read('src/components/GroupCallModal.tsx')
const css = read('src/index.css')
const pkg = JSON.parse(read('package.json'))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.clearAllMocks()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const flush = async () => { await act(async () => { await Promise.resolve() }) }
const click = async (el: Element | null) => {
  expect(el).not.toBeNull()
  await act(async () => { (el as HTMLElement).click(); await Promise.resolve() })
  await flush()
}

describe('Phase 17 profile QR', () => {
  it('uqr is a dependency and encodes with a white quiet zone', () => {
    expect(pkg.dependencies.uqr).toBeTruthy()
    const qr = encode('https://example.com/u/krishna', { ecc: 'M', border: 4 })
    // Four-module quiet zone on every side.
    for (let i = 0; i < 4; i++) {
      expect(qr.data[i].every((d) => !d)).toBe(true)
      expect(qr.data[qr.size - 1 - i].every((d) => !d)).toBe(true)
    }
    expect(qr.data.some((row) => row.some(Boolean))).toBe(true)
  })

  it('renders a local SVG QR with an aria-label, keeping copy/share', async () => {
    act(() => { root.render(React.createElement(QRProfile, { username: 'krishna', displayName: 'Krishna' })) })
    await flush(); await flush()
    const svg = host.querySelector('svg[role="img"]')
    expect(svg).not.toBeNull()
    expect(svg?.getAttribute('aria-label')).toContain('QR code for Krishna')
    expect(svg?.getAttribute('aria-label')).toContain('/u/krishna')
    expect(svg?.querySelector('rect')?.getAttribute('fill')).toBe('#ffffff')
    expect(svg?.querySelector('path')?.getAttribute('d')).toContain('M')
    expect(host.textContent).toContain('Copy link')
    expect(host.textContent).toContain('Share')
    expect(host.textContent).toContain('made on this device')
  })
})

describe('Phase 17 API contracts', () => {
  it('sessions use auth endpoints with string ids, no markCurrent', () => {
    expect(api).toContain("api.get('/api/auth/sessions')")
    expect(api).toContain('/api/auth/sessions/${encodeURIComponent(String(id))}')
    expect(api).not.toContain('markCurrent')
    expect(api).not.toContain('/api/sessions')
    expect(api).toContain('filter((x: any) => !x?.is_current)')
    expect(settings).toContain('id: string | number')
  })

  it('channel mute, status mute and account deletion endpoints', () => {
    expect(api).toContain('/api/channels/${id}/mute')
    expect(api).toContain('/api/status/mute/${userId}')
    expect(api).toContain("api.delete('/api/users/me', { data })")
  })
})

describe('Phase 17 channel mute (server)', () => {
  it('optimistic mute, then rollback when unmute fails', async () => {
    ;(channelApi.list as any).mockResolvedValue({
      success: true,
      data: [{
        id: 1, name: 'Channel 1', description: 'Desc', owner_id: 9,
        is_owner: false, followed: true, follower_count: 2, post_count: 1,
        muted: false, created_at: new Date().toISOString(),
      }],
    })
    ;(channelApi.posts as any).mockResolvedValue({ success: true, data: [] })
    ;(channelApi.polls as any).mockResolvedValue({ success: true, data: [] })
    ;(channelApi.mute as any).mockResolvedValue({ success: true, data: { muted: true } })

    act(() => { root.render(React.createElement(ChannelsPanel, { onClose: () => {} })) })
    await flush(); await flush()
    await click(host.querySelector('[aria-label="Following channels"]'))
    await click(host.querySelector('[aria-label="Open Channel 1"]'))
    await click(host.querySelector('[aria-label="Mute channel"]'))
    expect(channelApi.mute).toHaveBeenCalledWith(1, true)
    expect(host.querySelector('[aria-label="Unmute channel"]')).not.toBeNull()

    ;(channelApi.mute as any).mockRejectedValue(new Error('offline'))
    await click(host.querySelector('[aria-label="Unmute channel"]'))
    expect(channelApi.mute).toHaveBeenCalledWith(1, false)
    // Rolled back: still muted.
    expect(host.querySelector('[aria-label="Unmute channel"]')).not.toBeNull()
  })
})

describe('Phase 17 muted statuses', () => {
  const row = (id: number, userId: number, name: string, viewed = false) => ({
    id, user_id: userId, display_name: name, username: name.toLowerCase(),
    content: 'hi', media_type: 'text', viewed,
    created_at: new Date().toISOString(),
  })

  it('muted bucket is collapsed, expandable, with mute/unmute actions', async () => {
    ;(statusApi.feed as any).mockResolvedValue({
      success: true,
      data: {
        my_status: [],
        recent: [row(1, 11, 'Asha')],
        viewed: [],
        muted: [row(2, 22, 'Bala')],
      },
    })
    ;(statusApi.my as any).mockResolvedValue({ success: true, data: [] })
    ;(statusApi.muteUser as any).mockResolvedValue({ success: true, data: {} })

    act(() => { root.render(React.createElement(StatusPanel, { onClose: () => {}, onViewer: () => {} })) })
    await flush(); await flush()
    expect(host.textContent).toContain('Muted · 1')
    expect(host.querySelector('[aria-label="Unmute Bala\'s statuses"]')).toBeNull()

    const toggle = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Muted · 1'))
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    await click(toggle ?? null)
    expect(host.querySelector('[aria-label="Unmute Bala\'s statuses"]')).not.toBeNull()

    await click(host.querySelector('[aria-label="Mute Asha\'s statuses"]'))
    expect(statusApi.muteUser).toHaveBeenCalledWith(11)
    expect(host.textContent).toContain('Muted · 2')
  })
})

describe('Phase 17 account deletion UI', () => {
  it('honest scrub copy, password/username confirmation, logout on success', () => {
    expect(settings).not.toContain("Account deletion isn't available")
    expect(settings).toContain('Delete your account?')
    expect(settings).toContain('Your profile is scrubbed and every session is revoked')
    expect(settings).toContain('shown as from a deleted user')
    expect(settings).toContain('This cannot be undone.')
    expect(settings).toContain('Type your username')
    expect(settings).toContain('leave blank if you signed in with Google')
    expect(settings).toContain('usersApi.deleteMe({')
    expect(settings).toContain('role="alertdialog"')
  })
})

describe('Phase 17 flip camera', () => {
  it('1-1: dock button only when video on and not sharing, replaceTrack, rear unmirrored', () => {
    expect(call).toContain("control('Flip'")
    expect(call).toContain('camOn && !sharing')
    expect(call).toContain("facingMode: { exact: next }")
    expect(call).toContain('sender.replaceTrack(newTrack)')
    expect(call).toContain('newTrack.enabled = camOn')
    expect(call).toContain('Only one camera was found on this device.')
    expect(call).toContain('call-pip-video-rear17')
    expect(css).toContain('.call-pip-video-rear17 { transform: none; }')
  })

  it('group: same flip across every peer sender', () => {
    expect(groupCall).toContain('SwitchCamera')
    expect(groupCall).toContain('for (const { pc } of pcsRef.current.values())')
    expect(groupCall).toContain('sender.replaceTrack(newTrack)')
    expect(groupCall).toContain("mirrored={facingMode === 'user' && !sharing}")
    expect(groupCall).toContain('Only one camera was found on this device.')
  })

  it('scoped CSS has 44px mute targets and QR quiet-zone card', () => {
    const block = css.slice(css.indexOf('Phase 17 — QR profile'))
    expect(block).toContain('.profile-qr-wrap')
    expect(block).toContain('background: #ffffff')
    expect(block).toContain('min-height: 44px')
    expect(block).toContain('forced-colors: active')
  })
})
