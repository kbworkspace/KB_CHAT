import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

vi.mock('../../services/api', () => ({
  communityApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    addGroup: vi.fn(),
    removeGroup: vi.fn(),
    announce: vi.fn(),
    announcements: vi.fn(),
  },
}))

import { CommunitiesPanel } from '../CommunitiesPanel'
import { communityApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'

const api = communityApi as any
let host: HTMLDivElement
let root: Root

const owned = {
  id: 1, name: 'Alpha', description: 'Study circle', owner_id: 7,
  created_at: '2026-12-01T00:00:00Z',
  groups: [{ id: 9, title: 'Physics', avatar_url: null, member_count: 2 }],
}
const joined = {
  id: 2, name: 'Beta', description: 'Neighbours', owner_id: 8,
  created_at: '2026-12-02T00:00:00Z',
  groups: [{ id: 10, title: 'Block A', avatar_url: null, member_count: 3 }],
}
const conversations = [
  { id: 9, is_group: true, title: 'Physics', members: [
    { user_id: 7, display_name: 'Owner', username: 'owner', is_online: true },
    { user_id: 8, display_name: 'Mem', username: 'mem' },
  ], last_message: null },
  { id: 10, is_group: true, title: 'Block A', members: [], last_message: null },
  { id: 11, is_group: true, title: 'Chemistry', members: [{ user_id: 7 }], last_message: null },
]

function render() {
  act(() => {
    root.render(React.createElement(CommunitiesPanel, {
      onClose: vi.fn(), conversations, onOpenChat: vi.fn(),
    }))
  })
}
async function settle() { await act(async () => {}); await act(async () => {}) }
async function nextFrame() { await act(async () => { await new Promise((r) => requestAnimationFrame(r)) }) }
async function openAlpha() {
  render(); await settle()
  click(host.querySelector('[aria-label="Open Alpha"]')!); await settle()
}
function click(el: Element) {
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
}
function buttonWith(text: string) {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!
}
function escape() {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
}
function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 7, username: 'owner', display_name: 'Owner' } as any })
  api.list.mockResolvedValue({ success: true, data: [owned, joined] })
  api.announcements.mockResolvedValue({ success: true, data: [] })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Phase 9 Communities', () => {
  it('filters and searches across owned/joined sections', async () => {
    render(); await settle()
    click(buttonWith('You’re in'))
    expect(host.querySelector('[aria-label="Open Beta"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Open Alpha"]')).toBeNull()
    click(buttonWith('All'))
    setValue(host.querySelector('input[aria-label="Search communities and groups"]') as HTMLInputElement, 'physics')
    expect(host.querySelector('[aria-label="Open Alpha"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Open Beta"]')).toBeNull()
    expect(host.textContent).toContain('1 community matching')
  })

  it('Escape closes menu, then detail, returning focus to the card', async () => {
    render(); await settle()
    const card = host.querySelector('[aria-label="Open Alpha"]') as HTMLElement
    card.focus()
    click(card); await settle()
    expect(host.textContent).toContain('Announcements')
    click(host.querySelector('button[aria-label="Community options"]')!)
    expect(host.querySelector('[role="menu"]')).not.toBeNull()
    escape()
    expect(host.querySelector('[role="menu"]')).toBeNull()
    expect(host.textContent).toContain('Announcements')
    escape()
    expect(host.querySelector('[aria-label="Open Alpha"]')).not.toBeNull()
    await act(async () => { await new Promise((r) => requestAnimationFrame(r)) })
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Open Alpha"]'))
  })

  it('edits through the existing PATCH API with inline validation', async () => {
    render(); await settle()
    click(host.querySelector('[aria-label="Open Alpha"]')!); await settle()
    click(host.querySelector('button[aria-label="Community options"]')!)
    click(buttonWith('Edit community'))
    const name = host.querySelector('input[placeholder^="Community name"]') as HTMLInputElement
    setValue(name, '   ')
    expect(host.textContent).toContain('Add a name to save your changes.')
    expect((buttonWith('Save changes') as HTMLButtonElement).disabled).toBe(true)
    expect(name.getAttribute('aria-describedby')).toBe('community-form-hint')
    expect(api.update).not.toHaveBeenCalled()
    setValue(name, 'Alpha Prime')
    api.update.mockResolvedValue({ success: true, data: { ...owned, name: 'Alpha Prime' } })
    await act(async () => { click(buttonWith('Save changes')) })
    expect(api.update).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Alpha Prime', description: 'Study circle' }))
    expect(host.textContent).toContain('Alpha Prime')
    expect(host.textContent).toContain('Community updated.')
  })

  it('delete and unlink use confirmation dialogs, never window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm')
    render(); await settle()
    click(host.querySelector('[aria-label="Open Alpha"]')!); await settle()
    click(buttonWith('Groups'))
    click(host.querySelector('button[aria-label="Unlink Physics"]')!)
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain('lose access to its announcements')
    escape()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(api.removeGroup).not.toHaveBeenCalled()
    click(host.querySelector('button[aria-label="Community options"]')!)
    click(buttonWith('Delete community'))
    expect(host.querySelector('[role="alertdialog"]')?.textContent).toContain('groups and their messages stay untouched')
    api.remove.mockResolvedValue({ success: true, data: null })
    await act(async () => { click(buttonWith('Delete community')) })
    expect(api.remove).toHaveBeenCalledWith(1)
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('announcement thread errors are visible with retry', async () => {
    api.announcements.mockRejectedValueOnce(new Error('offline'))
    render(); await settle()
    click(host.querySelector('[aria-label="Open Alpha"]')!); await settle()
    expect(host.textContent).toContain('Couldn’t load announcements.')
    api.announcements.mockResolvedValue({ success: true, data: [] })
    click(buttonWith('Try again')); await settle()
    expect(host.textContent).toContain('No announcements yet.')
  })

  it('owner with no linked groups can still announce to joined members (Phase 21)', async () => {
    api.list.mockResolvedValue({ success: true, data: [{ ...owned, groups: [] }] })
    render(); await settle()
    click(host.querySelector('[aria-label="Open Alpha"]')!); await settle()
    expect(host.querySelector('textarea[aria-label="Write an announcement"]')).not.toBeNull()
    expect(host.textContent).toContain('notifies members · not sent to groups')
    click(buttonWith('Groups'))
    expect(host.textContent).toContain('No groups linked yet')
  })


  it('Create dialog: empty name is disabled with a hint, Escape/Cancel return focus to Create', async () => {
    render(); await settle()
    const create = host.querySelector('.communities-create-btn') as HTMLElement
    create.focus(); click(create)
    const submit = buttonWith('Create community') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(host.textContent).toContain('Add a name to create your community.')
    const name = host.querySelector('input[placeholder^="Community name"]') as HTMLInputElement
    expect(name.getAttribute('aria-describedby')).toBe('community-form-hint')
    setValue(name, 'Gamma')
    expect(submit.disabled).toBe(false)
    expect(host.textContent).not.toContain('Add a name to create your community.')
    escape(); await nextFrame()
    expect(host.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(create)
    click(create)
    click(buttonWith('Cancel')); await nextFrame()
    expect(document.activeElement).toBe(create)
  })

  it('Create from empty and no-match states returns focus to that exact button', async () => {
    api.list.mockResolvedValue({ success: true, data: [] })
    render(); await settle()
    const emptyCreate = buttonWith('Create a community')
    emptyCreate.focus(); click(emptyCreate)
    escape(); await nextFrame()
    expect(document.activeElement).toBe(emptyCreate)
  })

  it('Create from search no-match returns focus to that exact button', async () => {
    render(); await settle()
    setValue(host.querySelector('input[aria-label="Search communities and groups"]') as HTMLInputElement, 'Zeta')
    const create = buttonWith('Create “Zeta”')
    create.focus(); click(create)
    expect((buttonWith('Create community') as HTMLButtonElement).disabled).toBe(false)
    escape(); await nextFrame()
    expect(document.activeElement).toBe(create)
  })

  it('Edit from options menu returns focus to Community options after Escape and Cancel', async () => {
    await openAlpha()
    const options = host.querySelector('button[aria-label="Community options"]') as HTMLElement
    options.focus(); click(options)
    click(buttonWith('Edit community'))
    expect(host.querySelector('[role="menu"]')).toBeNull()
    escape(); await nextFrame()
    expect(host.textContent).toContain('Announcements')
    expect(document.activeElement).toBe(options)
    click(options); click(buttonWith('Edit community'))
    click(buttonWith('Cancel')); await nextFrame()
    expect(document.activeElement).toBe(options)
  })

  it('Edit and Delete from About return focus to their exact buttons', async () => {
    await openAlpha()
    click(buttonWith('About'))
    const edit = buttonWith('Edit community')
    edit.focus(); click(edit)
    escape(); await nextFrame()
    expect(document.activeElement).toBe(edit)
    const del = buttonWith('Delete community')
    del.focus(); click(del)
    expect(host.querySelector('[role="alertdialog"]')).not.toBeNull()
    click(buttonWith('Cancel')); await nextFrame()
    expect(document.activeElement).toBe(del)
  })

  it('Delete from options menu returns focus to Community options', async () => {
    await openAlpha()
    const options = host.querySelector('button[aria-label="Community options"]') as HTMLElement
    options.focus(); click(options)
    click(buttonWith('Delete community'))
    escape(); await nextFrame()
    expect(host.querySelector('[role="alertdialog"]')).toBeNull()
    expect(document.activeElement).toBe(options)
  })

  it('Add-group picker and unlink confirmation return focus to their openers', async () => {
    await openAlpha()
    click(buttonWith('Groups'))
    const add = buttonWith('Add one of your groups')
    add.focus(); click(add)
    expect(host.textContent).toContain('Add a group')
    escape(); await nextFrame()
    expect(document.activeElement).toBe(add)
    click(add)
    click(host.querySelector('button[aria-label="Close group picker"]')!); await nextFrame()
    expect(document.activeElement).toBe(add)
    const unlink = host.querySelector('button[aria-label="Unlink Physics"]') as HTMLElement
    unlink.focus(); click(unlink)
    escape(); await nextFrame()
    expect(document.activeElement).toBe(unlink)
    click(unlink)
    click(buttonWith('Cancel')); await nextFrame()
    expect(document.activeElement).toBe(unlink)
  })

  it('CSS is scoped and covers accessibility preferences', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
    const phase9 = css.slice(css.indexOf('PHASE 9 — Communities'), css.indexOf('Phase 9.2'))
    expect(phase9).toContain('.communities-card')
    expect(phase9).toContain('prefers-reduced-motion')
    expect(phase9).toContain('prefers-reduced-transparency')
    expect(phase9).toContain('prefers-contrast: more')
    expect(phase9).toContain('forced-colors: active')
    expect(phase9).not.toContain('.status-')
    expect(phase9).not.toContain('.calls-')
    expect(phase9).not.toContain('box-shadow: 0 0')
  })
})
