/**
 * Phase 50.1 — Status audience blank-screen regression.
 * Krishna: posting a Status, tapping Close Friends / Selected people
 * made the screen blank. These render the REAL StatusPanel composer
 * (not source strings) with the exact payload shapes that can reach
 * the audience picker: empty contacts, failed loads, and malformed /
 * undefined fields. The composer must stay on screen in every case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'

vi.mock('../../services/api', () => ({
  authApi: { me: vi.fn() },
  getLastRefreshUser: () => null,
  statusApi: {
    feed: vi.fn(), my: vi.fn(), archive: vi.fn(), closeFriends: vi.fn(),
    saveCloseFriends: vi.fn(), featherToday: vi.fn(), planes: vi.fn(),
    create: vi.fn(), createMedia: vi.fn(), del: vi.fn(), repost: vi.fn(),
    muteUser: vi.fn(), unmuteUser: vi.fn(), postFeather: vi.fn(),
    sendPlane: vi.fn(), replyPlane: vi.fn(), thankPlane: vi.fn(),
  },
  extendedApi: { contacts: vi.fn() },
}))

import { StatusPanel } from '../StatusPanel'
import { statusApi, extendedApi } from '../../services/api'
import { normalizePeople, normalizeIds, audienceSummary, peopleNamesSummary } from '../../utils/status'

const ok = (data: any) => ({ success: true, data })
let host: HTMLDivElement
let root: Root

const flush = async () => { await act(async () => { await Promise.resolve() }) }
const click = async (el: Element | null) => {
  expect(el, 'click target exists').not.toBeNull()
  await act(async () => { (el as HTMLElement).click(); await Promise.resolve() })
  await flush(); await flush()
}
const byText = (text: string) =>
  [...host.querySelectorAll('button, label')].find((el) => el.textContent?.includes(text)) || null

async function openComposer() {
  act(() => { root.render(React.createElement(StatusPanel, { onClose: () => {}, onViewer: () => {} })) })
  await flush(); await flush()
  await click(byText('Add'))
  expect(host.textContent).toContain('Who can see this?')
}

function baseMocks() {
  ;(statusApi.feed as any).mockResolvedValue(ok({ my_status: [], recent: [], viewed: [], muted: [] }))
  ;(statusApi.my as any).mockResolvedValue(ok([]))
  ;(statusApi.archive as any).mockResolvedValue(ok([]))
  ;(statusApi.featherToday as any).mockRejectedValue(new Error('offline'))
  ;(statusApi.planes as any).mockResolvedValue(ok({ inbox: [], sent: [] }))
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  vi.clearAllMocks()
  localStorage.clear()
  baseMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

describe('Phase 50.1 audience picker never blanks the composer', () => {
  it('empty contacts + empty Close Friends', async () => {
    ;(extendedApi.contacts as any).mockResolvedValue(ok([]))
    ;(statusApi.closeFriends as any).mockResolvedValue(ok({ friend_ids: [], friends: [] }))
    await openComposer()
    await click(byText('Selected people'))
    expect(host.textContent).toContain('No contacts yet')
    expect(host.textContent).toContain('Who can see this?')
    await click(byText('Close Friends'))
    expect(host.textContent).toContain('Your Close Friends list is empty.')
    await click(byText('Edit Close Friends list'))
    expect(host.textContent).toContain('No contacts yet')
    expect(host.textContent).toContain('Publish')
  })

  it('contacts load fails + Close Friends load fails', async () => {
    ;(extendedApi.contacts as any).mockRejectedValue(new Error('offline'))
    ;(statusApi.closeFriends as any).mockRejectedValue(new Error('offline'))
    await openComposer()
    await click(byText('Selected people'))
    expect(host.textContent).toContain('People could not be loaded.')
    expect(host.textContent).toContain('Retry')
    await click(byText('Close Friends'))
    expect(host.textContent).toContain('Close Friends could not be loaded.')
    expect(host.textContent).toContain('Retry loading Close Friends')
    expect(host.textContent).toContain('Publish')
  })

  it('malformed payloads: non-array contacts, null rows, undefined fields', async () => {
    ;(extendedApi.contacts as any).mockResolvedValue(ok({
      contacts: [{ id: 2, display_name: 'Bala', username: 'bala' }],
    }))
    ;(statusApi.closeFriends as any).mockResolvedValue(ok({ friend_ids: [2, null, 'x'], friends: [] }))
    await openComposer()
    await click(byText('Selected people'))
    expect(host.textContent).toContain('Who can see this?')
    await click(byText('Close Friends'))
    expect(host.textContent).toContain('Who can see this?')
    expect(host.textContent).toContain('Publish')
  })

  it('contacts with null/undefined-field rows render safely', async () => {
    ;(extendedApi.contacts as any).mockResolvedValue(ok([
      null,
      { id: 2 },
      { id: 3, display_name: null, username: null, avatar_url: null },
      { display_name: 'No Id', username: 'noid' },
      { id: 4, display_name: 'Dev', username: 'dev' },
    ]))
    ;(statusApi.closeFriends as any).mockResolvedValue(ok({ friend_ids: [4, 99], friends: [] }))
    await openComposer()
    await click(byText('Selected people'))
    expect(host.textContent).toContain('Dev')
    expect(host.textContent).toContain('Who can see this?')
    await click(byText('Close Friends'))
    expect(host.textContent).toContain('Close Friends')
    await click(byText('Edit Close Friends list'))
    expect(host.textContent).toContain('Dev')
    expect(host.textContent).toContain('Publish')
  })

  it('picking a person shows the chip and enables the audience', async () => {
    ;(extendedApi.contacts as any).mockResolvedValue(ok([
      { id: 2, display_name: 'Bala', username: 'bala' },
      { id: 3, display_name: 'Chitra', username: 'chitra' },
    ]))
    ;(statusApi.closeFriends as any).mockResolvedValue(ok({ friend_ids: [3], friends: [] }))
    await openComposer()
    await click(byText('Selected people'))
    await click(byText('Bala'))
    expect(host.textContent).toContain('Selected people · 1 person: Bala')
    expect(host.querySelector('[aria-label="Remove Bala from audience"]')).not.toBeNull()
    await click(byText('Close Friends'))
    expect(host.textContent).toContain('Close Friends · 1 person: Chitra')
  })

  it('undefined data envelopes', async () => {
    ;(extendedApi.contacts as any).mockResolvedValue({ success: true })
    ;(statusApi.closeFriends as any).mockResolvedValue({ success: true })
    await openComposer()
    await click(byText('Selected people'))
    expect(host.textContent).toContain('Who can see this?')
    await click(byText('Close Friends'))
    expect(host.textContent).toContain('Publish')
  })
})

describe('Phase 50.1 payload normalization (unit)', () => {
  it('normalizePeople accepts array/wrappers, drops null and id-less rows', () => {
    expect(normalizePeople(null)).toEqual([])
    expect(normalizePeople(undefined)).toEqual([])
    expect(normalizePeople('nope')).toEqual([])
    expect(normalizePeople({ contacts: [{ id: 1, display_name: 'Asha' }, null, { username: 'x' }] }))
      .toEqual([{ id: 1, display_name: 'Asha', username: null, avatar_url: null }])
    expect(normalizePeople([{ user_id: '2', display_name: 42, username: 'bala' }]))
      .toEqual([{ id: 2, display_name: null, username: 'bala', avatar_url: null }])
  })
  it('normalizeIds + summaries survive malformed input', () => {
    expect(normalizeIds([1, '2', null, 'x', 1, -3])).toEqual([1, 2])
    expect(normalizeIds('3')).toEqual([])
    expect(peopleNamesSummary([1] as any, null as any)).toBe('')
    expect(audienceSummary('close_friends', [] as any, 'x' as any, null as any))
      .toContain('loading')
    expect(audienceSummary('selected', null as any, null, undefined as any))
      .toContain('pick at least one')
  })
})
