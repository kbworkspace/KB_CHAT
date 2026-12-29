/**
 * Phase 46 panel-data prefetch: staggered idle warm-up of Status /
 * Calls / Communities / Channels into the shared panel cache, gated by
 * auth + data saver, fresh-cache aware, failures swallowed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../services/api', () => ({
  statusApi: { feed: vi.fn(), my: vi.fn(), archive: vi.fn() },
  callsApi: { history: vi.fn() },
  communityApi: { list: vi.fn(), discover: vi.fn() },
  channelApi: { list: vi.fn() },
}))
vi.mock('../../store/auth', () => ({
  useAuthStore: { getState: () => ({ user: { id: 7 } }) },
}))

import {
  prefetchPanelData, schedulePanelDataPrefetch, resetPanelDataPrefetchSchedule,
  PANEL_PREFETCH_ORDER, PANEL_PREFETCH_STAGGER_MS,
} from '../prefetchPanelData'
import { clearPanelCache, getPanelCache, setPanelCache } from '../panelCache'
import { statusApi, callsApi, communityApi, channelApi } from '../../services/api'

const UID = 7
const current = () => true

beforeEach(() => {
  vi.clearAllMocks()
  clearPanelCache()
  resetPanelDataPrefetchSchedule()
})
afterEach(() => { vi.useRealTimers() })

describe('phase46 prefetchPanelData', () => {
  it('runs panels in order, staggered between tasks', async () => {
    const order: string[] = []
    const sleeps: number[] = []
    const tasks = Object.fromEntries(
      PANEL_PREFETCH_ORDER.map((k) => [k, async () => { order.push(k) }]),
    )
    const done = await prefetchPanelData(UID, {
      tasks, isCurrentUser: current,
      sleep: async (ms) => { sleeps.push(ms) },
    })
    expect(order).toEqual(['status', 'calls', 'communities', 'channels'])
    expect(done).toEqual(order)
    expect(sleeps).toEqual([
      PANEL_PREFETCH_STAGGER_MS, PANEL_PREFETCH_STAGGER_MS, PANEL_PREFETCH_STAGGER_MS,
    ])
  })

  it('skips when unauthenticated, data saver on, or save-data/2G', async () => {
    const task = vi.fn(async () => {})
    const tasks = { status: task }
    expect(await prefetchPanelData(null, { tasks, isCurrentUser: current })).toEqual([])
    expect(await prefetchPanelData(UID, { tasks, isCurrentUser: current, dataSaver: true })).toEqual([])
    expect(await prefetchPanelData(UID, {
      tasks, isCurrentUser: current, connection: { saveData: true, effectiveType: '4g' },
    })).toEqual([])
    expect(await prefetchPanelData(UID, {
      tasks, isCurrentUser: current, connection: { saveData: false, effectiveType: '2g' },
    })).toEqual([])
    expect(task).not.toHaveBeenCalled()
  })

  it('stops when the account changes mid-run', async () => {
    let checks = 0
    const tasks = Object.fromEntries(
      PANEL_PREFETCH_ORDER.map((k) => [k, vi.fn(async () => {})]),
    )
    const done = await prefetchPanelData(UID, {
      tasks, staggerMs: 0,
      isCurrentUser: () => ++checks <= 2, // current for status, then gone
    })
    expect(done).toEqual(['status'])
  })

  it('skips panels whose cache is fresh, fetches the rest', async () => {
    setPanelCache('status', UID, { feed: {}, myFull: [], archive: [] })
    const statusTask = vi.fn(async () => {})
    const callsTask = vi.fn(async () => {})
    const done = await prefetchPanelData(UID, {
      tasks: { status: statusTask, calls: callsTask, communities: async () => {}, channels: async () => {} },
      isCurrentUser: current, staggerMs: 0,
    })
    expect(statusTask).not.toHaveBeenCalled()
    expect(callsTask).toHaveBeenCalledOnce()
    expect(done).not.toContain('status')
  })

  it('a failing panel is swallowed and the rest still prefetch', async () => {
    const done = await prefetchPanelData(UID, {
      tasks: {
        status: async () => { throw new Error('boom') },
        calls: async () => {}, communities: async () => {}, channels: async () => {},
      },
      isCurrentUser: current, staggerMs: 0,
    })
    expect(done).toEqual(['calls', 'communities', 'channels'])
  })

  it('real tasks fill the shared cache with panel-shaped rows', async () => {
    ;(statusApi.feed as any).mockResolvedValue({
      success: true, data: { my_status: [{ id: 1 }], recent: [{ id: 2 }], viewed: [] },
    })
    ;(statusApi.my as any).mockResolvedValue({ success: true, data: [{ id: 1, viewers: [] }] })
    ;(statusApi.archive as any).mockResolvedValue({ success: true, data: [{ id: 9 }] })
    ;(callsApi.history as any).mockResolvedValue({ success: true, data: [{ id: 3 }] })
    ;(communityApi.list as any).mockResolvedValue({
      success: true,
      data: [{ id: 4, name: 'Birds', role: 'member', member_count: 12, muted: true }],
    })
    ;(communityApi.discover as any).mockResolvedValue({
      success: true, data: [{ id: 5, name: 'Open', is_public: true }],
    })
    ;(channelApi.list as any).mockResolvedValue({
      success: true, data: [{ id: 6, name: 'News', followed: true, muted: true }],
    })

    const done = await prefetchPanelData(UID, { isCurrentUser: current, staggerMs: 0 })
    expect(done).toEqual(PANEL_PREFETCH_ORDER)

    const status = getPanelCache<any>('status', UID)
    expect(status.feed.recent).toEqual([{ id: 2 }])
    expect(status.feed.muted).toEqual([]) // bucket defaulted like the panel
    expect(status.myFull).toEqual([{ id: 1, viewers: [] }])
    expect(status.archive).toEqual([{ id: 9 }])

    expect(getPanelCache('calls', UID)).toEqual([{ id: 3 }])

    const comm = getPanelCache<any>('communities', UID)
    expect(comm.lists[0]).toMatchObject({ id: 4, name: 'Birds', role: 'member', joined: true, member_count: 12, muted: true })
    expect(comm.discover[0]).toMatchObject({ id: 5, is_public: true })

    const chan = getPanelCache<any>('channels', UID)
    expect(chan.channels[0]).toMatchObject({ id: 6, name: 'News', followed: true, muted: true })

    // Another account never sees this cache.
    expect(getPanelCache('status', 999)).toBeNull()
    expect(getPanelCache('channels', null)).toBeNull()
  })
})

describe('phase46 schedulePanelDataPrefetch', () => {
  it('defers to idle/timeout, runs once per account, gated call keeps the slot', async () => {
    vi.useFakeTimers()
    const task = vi.fn(async () => {})
    const deps = {
      tasks: { status: task, calls: async () => {}, communities: async () => {}, channels: async () => {} },
      isCurrentUser: current, staggerMs: 0,
    }
    // Data saver on: nothing scheduled, slot not consumed.
    schedulePanelDataPrefetch(UID, { ...deps, dataSaver: true })
    await vi.advanceTimersByTimeAsync(10000)
    expect(task).not.toHaveBeenCalled()

    schedulePanelDataPrefetch(UID, deps)
    schedulePanelDataPrefetch(UID, deps) // duplicate: no-op
    expect(task).not.toHaveBeenCalled() // still deferred
    await vi.advanceTimersByTimeAsync(10000)
    expect(task).toHaveBeenCalledOnce()

    // Already scheduled for this account: later calls do not re-run.
    schedulePanelDataPrefetch(UID, deps)
    await vi.advanceTimersByTimeAsync(10000)
    expect(task).toHaveBeenCalledOnce()
  })

  it('cancel before idle re-arms scheduling', async () => {
    vi.useFakeTimers()
    const task = vi.fn(async () => {})
    const deps = {
      tasks: { status: task, calls: async () => {}, communities: async () => {}, channels: async () => {} },
      isCurrentUser: current, staggerMs: 0,
    }
    const cancel = schedulePanelDataPrefetch(UID, deps)
    cancel()
    await vi.advanceTimersByTimeAsync(10000)
    expect(task).not.toHaveBeenCalled()
    schedulePanelDataPrefetch(UID, deps)
    await vi.advanceTimersByTimeAsync(10000)
    expect(task).toHaveBeenCalledOnce()
  })
})
