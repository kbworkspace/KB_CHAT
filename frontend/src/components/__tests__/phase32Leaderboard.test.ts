/**
 * Phase 32 part A: Secret Santa removed + Leaderboard rebuilt.
 * Render tests mock usersApi; source guards keep the removed feature
 * from creeping back and pin the honest-scoring copy.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const api = vi.hoisted(() => ({
  leaderboard: vi.fn(),
  setLeaderboardHidden: vi.fn(),
}))

vi.mock('../../services/api', () => ({
  usersApi: { leaderboard: api.leaderboard, setLeaderboardHidden: api.setLeaderboardHidden },
}))

import { Leaderboard } from '../Leaderboard'

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')

let host: HTMLDivElement
let root: Root

function render() {
  act(() => { root.render(React.createElement(Leaderboard, { onClose: () => {} })) })
}
async function flush() {
  await act(async () => {})
  await act(async () => {})
}
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
function tabByText(text: string) {
  return Array.from(host.querySelectorAll('[role="tab"]')).find(b => b.textContent?.includes(text))!
}

const row = (rank: number, id: number, name: string, count: number, me = false) => ({
  rank, user_id: id, username: name.toLowerCase(), display_name: name,
  avatar_url: null, is_online: false, message_count: count, reaction_count: 0,
  count, is_current_user: me,
})

const payload = {
  users: [row(1, 2, 'Alice', 30), row(2, 3, 'Bob', 20), row(3, 4, 'Cara', 10), row(4, 1, 'Me', 5, true)],
  me: { rank: 4, message_count: 5, reaction_count: 1, count: 5, hidden: false },
  total_ranked: 4,
  period_start: '2026-12-21T00:00:00+00:00',
  period_end: '2026-12-28T00:00:00+00:00',
}

beforeEach(() => {
  vi.clearAllMocks()
  api.leaderboard.mockResolvedValue({ success: true, data: payload })
  api.setLeaderboardHidden.mockResolvedValue({ success: true, data: { hidden: true } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('phase32 Leaderboard', () => {
  it('podium top3 + list + pinned your rank + scoring explainer', async () => {
    render()
    await flush()
    expect(api.leaderboard).toHaveBeenCalledWith('global', 'weekly', 'messages')
    const text = host.textContent || ''
    expect(host.querySelector('[aria-label="Top 3"]')).toBeTruthy()
    expect(text).toContain('Alice')
    expect(text).toContain('30')
    expect(text).toContain('Your rank: #4 of 4')
    // Phase 34: explainer lives behind the header info button so the
    // ranked list gets the phone screen.
    expect(text).not.toContain('Deleted and system messages do not count')
    click(host.querySelector('button[aria-label="How ranking works"]')!)
    expect(host.textContent).toContain('How ranking works')
    expect(host.textContent).toContain('Deleted and system messages do not count')
    expect(text).toContain('Hide me')
    const sw = host.querySelector('[role="switch"]')!
    expect(sw.getAttribute('aria-checked')).toBe('false')
  })

  it('period/scope/category tabs refetch with real params', async () => {
    render()
    await flush()
    click(tabByText('Monthly'))
    await flush()
    expect(api.leaderboard).toHaveBeenLastCalledWith('global', 'monthly', 'messages')
    click(tabByText('Friends'))
    await flush()
    expect(api.leaderboard).toHaveBeenLastCalledWith('friends', 'monthly', 'messages')
    click(tabByText('Reactions'))
    await flush()
    expect(api.leaderboard).toHaveBeenLastCalledWith('friends', 'monthly', 'reactions')
    expect(host.textContent).toContain('reactions received')
  })

  it('search filters the ranked list and clear restores it', async () => {
    render()
    await flush()
    const input = host.querySelector('input[aria-label="Search leaderboard"]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(input, 'bob')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
    expect(host.textContent).toContain('Bob')
    expect(host.querySelector('[aria-label="Top 3"]')).toBeFalsy()
    act(() => {
      setter.call(input, 'zzz')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
    expect(host.textContent).toContain('No match for')
  })

  it('hide-me switch calls the opt-out endpoint and reloads', async () => {
    render()
    await flush()
    click(host.querySelector('[role="switch"]')!)
    await flush()
    expect(api.setLeaderboardHidden).toHaveBeenCalledWith(true)
    expect(api.leaderboard.mock.calls.length).toBeGreaterThan(1)
  })

  it('error state is distinct from empty and Retry refetches', async () => {
    api.leaderboard.mockRejectedValueOnce(new Error('offline'))
    render()
    await flush()
    expect(host.textContent).toContain('Could not load the leaderboard')
    const retry = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Retry'))!
    click(retry)
    await flush()
    expect(host.textContent).toContain('Alice')
  })

  it('honest empty state (no fake rows)', async () => {
    api.leaderboard.mockResolvedValue({
      success: true,
      data: { users: [], me: { rank: null, message_count: 0, reaction_count: 0, count: 0, hidden: false }, total_ranked: 0 },
    })
    render()
    await flush()
    expect(host.textContent).toContain('No one ranked yet this week')
    expect(host.textContent).toContain('Not ranked yet this week')
  })
})

describe('phase32 Secret Santa removal', () => {
  it('no UI, api client, or backend route remains', () => {
    const group = src('GroupPanel.tsx')
    expect(group.toLowerCase()).not.toContain('santa')
    const apiTs = readFileSync(join(__dirname, '..', '..', 'services', 'api.ts'), 'utf8')
    expect(apiTs.toLowerCase()).not.toContain('santa')
    const backend = join(__dirname, '..', '..', '..', '..', 'backend')
    expect(existsSync(join(backend, 'app', 'api', 'secret_santa.py'))).toBe(false)
    expect(existsSync(join(backend, 'app', 'models', 'secret_santa.py'))).toBe(false)
    const main = readFileSync(join(backend, 'app', 'main.py'), 'utf8')
    expect(main.toLowerCase()).not.toContain('santa')
  })

  it('leaderboard css is scoped and imported by the component', () => {
    expect(src('Leaderboard.tsx')).toContain("import './phase32-leaderboard.css'")
    const css = src('phase32-leaderboard.css')
    expect(css).toContain('.kz32-lb-podium')
    expect(css).toContain('html[data-theme="light"]')
    expect(css).toContain('min-height: 44px')
  })

  it('phone width: filter groups stack and row avatars keep their box (Phase 33)', () => {
    const css = src('phase32-leaderboard.css')
    expect(src('Leaderboard.tsx')).toContain('kz32-lb-filter-row')
    expect(css).toContain('@media (max-width: 480px)')
    expect(css).toContain('.kz32-lb-filter-group { min-width: 0; width: 100%; }')
    // Inline span ignored width/height in rows -> sliver avatar.
    expect(css).toMatch(/\.kz32-lb-avatar \{[^}]*display: inline-flex;/)
  })
})
