// Phase 27.1: Polls page + AI poll images + phone conversation header.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react-dom/test-utils'
import { createRoot, type Root } from 'react-dom/client'
import React from 'react'
import { readFileSync } from 'fs'
import { join } from 'path'

vi.mock('../../services/api', () => ({
  pollApi: { list: vi.fn(), create: vi.fn(), vote: vi.fn(), delete: vi.fn(), close: vi.fn() },
  aiApi: { chat: vi.fn(), generateImage: vi.fn() },
  uploadApi: { upload: vi.fn() },
}))

import {
  PollPanel, PollCard, buildPollImagePrompt, pollValidationHint, dataUriToFile,
} from '../PollPanel'
import { pollApi, aiApi } from '../../services/api'
import { useAuthStore } from '../../store/auth'
import { formatLastSeen } from '../../utils/format'

const AI_IMG = 'https://image.pollinations.ai/prompt/pizza?width=768&height=768&seed=1&model=flux&nologo=true'

describe('buildPollImagePrompt', () => {
  it('puts the option first, question as context, bans text in image', () => {
    const p = buildPollImagePrompt('Dinner tonight?', 'Pizza')
    expect(p).toContain('Pizza')
    expect(p).toContain('Dinner tonight?')
    expect(p).toContain('no text')
  })
  it('works with question only (cover) and caps length', () => {
    expect(buildPollImagePrompt('Best beach?', '')).toContain('Best beach?')
    expect(buildPollImagePrompt('q'.repeat(900), 'o'.repeat(900)).length).toBeLessThanOrEqual(500)
  })
})

describe('pollValidationHint', () => {
  const o = (text: string, image: string | null = null) => ({ text, image })
  it('explains each blocker in plain words', () => {
    expect(pollValidationHint('', [o('A'), o('B')])).toContain('question')
    expect(pollValidationHint('Q?', [o('A'), o('')])).toContain('at least 2')
    expect(pollValidationHint('Q?', [o('Pizza'), o(' pizza ')])).toContain('same thing')
    expect(pollValidationHint('Q?', [o('A'), o('B')])).toBeNull()
    expect(pollValidationHint('Q?', [o('', AI_IMG), o('B')])).toBeNull()
  })
})

describe('dataUriToFile', () => {
  it('converts image data URIs and rejects junk', () => {
    const f = dataUriToFile('data:image/png;base64,iVBORw0KGgo=')
    expect(f?.type).toBe('image/png')
    expect(f?.name).toMatch(/\.png$/)
    expect(dataUriToFile('https://example.com/x.png')).toBeNull()
    expect(dataUriToFile('data:text/html;base64,PGI+')).toBeNull()
  })
})

describe('formatLastSeen (short, one line)', () => {
  const now = new Date('2026-12-23T09:22:00')
  it('never says "about N hours ago"', () => {
    expect(formatLastSeen('2026-12-22T23:22:00', false, now)).toBe('Last seen yesterday 11:22 PM')
    expect(formatLastSeen('2026-12-23T00:22:00', false, now)).toBe('Last seen 9h ago')
    expect(formatLastSeen('2026-12-23T09:02:00', false, now)).toBe('Last seen 20m ago')
    expect(formatLastSeen('2026-12-23T09:21:40', false, now)).toBe('Last seen just now')
    expect(formatLastSeen('2026-12-20T09:22:00', false, now)).toBe('Last seen 3d ago')
    expect(formatLastSeen('2026-12-01T09:22:00', false, now)).toBe('Last seen Dec 1')
    expect(formatLastSeen(null, false, now)).toBe('Offline')
    expect(formatLastSeen('garbage', false, now)).toBe('Offline')
    expect(formatLastSeen(null, true, now)).toBe('Online')
  })
})

describe('phone conversation header CSS contract', () => {
  const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8')
  const header = readFileSync(join(process.cwd(), 'src/components/ChatHeader.tsx'), 'utf8')
  it('subtitle never wraps word-by-word', () => {
    const block = css.slice(css.indexOf('Conversation header, phone fit'))
    expect(block).toContain('.chat-header-status')
    expect(block).toContain('white-space: nowrap')
    expect(block).toContain('text-overflow: ellipsis')
  })
  it('narrow phones hide inline search and show it in the menu', () => {
    expect(css).toContain('.chat-header-search')
    expect(css).toContain('.chat-header-menu-search')
    expect(header).toContain('btn-icon chat-header-search')
    expect(header).toContain('chat-header-menu-search')
    // Voice, video and menu stay inline at 44px.
    expect(header).toContain('aria-label="Voice call"')
    expect(header).toContain('aria-label="Video call"')
    expect(header).toContain('aria-label="More options"')
  })
  it('in-conversation panels run full-height on mobile', () => {
    expect(css).toContain('.chat-panels-sheet--full')
    const panels = readFileSync(join(process.cwd(), 'src/components/ChatPanels.tsx'), 'utf8')
    expect(panels).toContain('chat-panels-sheet--full')
    expect(panels).toContain('showPolls')
  })
})

let host: HTMLDivElement
let root: Root

function setField(el: HTMLInputElement, v: string) {
  act(() => {
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const click = (el: Element) =>
  act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const byLabel = (label: string) => host.querySelector(`button[aria-label="${label}"]`)!

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  useAuthStore.setState({ user: { id: 1, username: 'me', display_name: 'Me' } as any })
  ;(pollApi.list as any).mockResolvedValue({ success: true, data: [] })
})
afterEach(() => {
  act(() => { root.unmount() })
  host.remove()
})

async function openCreate() {
  act(() => { root.render(React.createElement(PollPanel, { conversationId: 9, onClose: () => {} })) })
  await act(async () => {})
  click(byLabel('Create poll'))
}

describe('PollPanel AI images', () => {
  it('generates an option image, previews it, and sends image_url on create', async () => {
    ;(aiApi.generateImage as any).mockResolvedValue({ success: true, data: { image_url: AI_IMG } })
    ;(pollApi.create as any).mockResolvedValue({
      success: true,
      data: {
        id: 5, question: 'Dinner?', is_multiple_choice: false, closes_at: null,
        correct_option_id: null, cover_image_url: null, is_anonymous: false,
        total_votes: 0, creator_id: 1, creator_name: 'Me',
        options: [
          { id: 50, text: 'Pizza', position: 0, vote_count: 0, voter_ids: [], image_url: AI_IMG },
          { id: 51, text: 'Sushi', position: 1, vote_count: 0, voter_ids: [], image_url: null },
        ],
      },
    })
    await openCreate()
    const inputs = host.querySelectorAll('input')
    setField(inputs[0] as HTMLInputElement, 'Dinner?')
    setField(host.querySelector('input[aria-label="Poll option 1"]') as HTMLInputElement, 'Pizza')
    setField(host.querySelector('input[aria-label="Poll option 2"]') as HTMLInputElement, 'Sushi')
    await act(async () => { click(byLabel('Generate AI image for option 1')) })
    expect(aiApi.generateImage).toHaveBeenCalledTimes(1)
    const [prompt, model] = (aiApi.generateImage as any).mock.calls[0]
    expect(prompt).toContain('Pizza')
    expect(model).toBe('flux')
    expect(host.querySelector(`img[src="${AI_IMG}"]`)).not.toBeNull()
    await act(async () => {
      Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Create Poll'))!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {})
    const payload = (pollApi.create as any).mock.calls[0][1]
    expect(payload.options[0]).toEqual({ text: 'Pizza', image_url: AI_IMG })
    expect(payload.options[1]).toEqual({ text: 'Sushi', image_url: null })
    // Card renders the option image for voters.
    expect(host.querySelector(`img[src="${AI_IMG}"]`)).not.toBeNull()
  })

  it('honest error on AI failure / rate limit, upload path still offered', async () => {
    ;(aiApi.generateImage as any).mockRejectedValueOnce({ response: { status: 429 } })
    await openCreate()
    setField(host.querySelectorAll('input')[0] as HTMLInputElement, 'Dinner?')
    setField(host.querySelector('input[aria-label="Poll option 1"]') as HTMLInputElement, 'Pizza')
    await act(async () => { click(byLabel('Generate AI image for option 1')) })
    expect(host.textContent).toContain('AI image limit reached')
    expect(host.textContent).toContain('upload a photo')
    ;(aiApi.generateImage as any).mockRejectedValueOnce(new Error('down'))
    await act(async () => { click(byLabel('Generate AI image for option 1')) })
    expect(host.textContent).toContain('AI image failed')
  })

  it('create stays disabled with a plain-words hint until valid', async () => {
    await openCreate()
    const createBtn = () =>
      Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Create Poll')) as HTMLButtonElement
    expect(createBtn().disabled).toBe(true)
    expect(host.textContent).toContain('Add a question')
    setField(host.querySelectorAll('input')[0] as HTMLInputElement, 'Dinner?')
    expect(host.textContent).toContain('at least 2 options')
    setField(host.querySelector('input[aria-label="Poll option 1"]') as HTMLInputElement, 'Pizza')
    setField(host.querySelector('input[aria-label="Poll option 2"]') as HTMLInputElement, 'pizza')
    expect(host.textContent).toContain('same thing')
    setField(host.querySelector('input[aria-label="Poll option 2"]') as HTMLInputElement, 'Sushi')
    expect(createBtn().disabled).toBe(false)
  })

  it('reorder and remove options work', async () => {
    await openCreate()
    setField(host.querySelector('input[aria-label="Poll option 1"]') as HTMLInputElement, 'First')
    setField(host.querySelector('input[aria-label="Poll option 2"]') as HTMLInputElement, 'Second')
    click(byLabel('Move option 2 up'))
    expect((host.querySelector('input[aria-label="Poll option 1"]') as HTMLInputElement).value).toBe('Second')
    click(Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Add option'))!)
    expect(host.querySelector('input[aria-label="Poll option 3"]')).not.toBeNull()
    click(byLabel('Remove option 3'))
    expect(host.querySelector('input[aria-label="Poll option 3"]')).toBeNull()
  })
})

describe('PollCard results', () => {
  it('shows cover, option images, anonymous + deadline, percent results', () => {
    const poll: any = {
      id: 7, question: 'Dinner?', is_multiple_choice: false,
      closes_at: new Date(Date.now() + 86_400_000).toISOString(),
      correct_option_id: null, cover_image_url: AI_IMG, is_anonymous: true,
      total_votes: 4, creator_id: 2, creator_name: 'Other',
      options: [
        { id: 70, text: 'Pizza', position: 0, vote_count: 3, voter_ids: [1], image_url: AI_IMG },
        { id: 71, text: 'Sushi', position: 1, vote_count: 1, voter_ids: [], image_url: null },
      ],
    }
    act(() => {
      root.render(React.createElement(PollCard, { poll, userId: 1, onVote: () => {}, onDelete: () => {} }))
    })
    expect(host.textContent).toContain('Anonymous')
    expect(host.textContent).toContain('Closes')
    expect(host.textContent).toContain('3 · 75%')
    expect(host.textContent).toContain('Voted')
    expect(host.querySelectorAll(`img[src="${AI_IMG}"]`).length).toBe(2)
  })
})
