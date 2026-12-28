/**
 * Phase 42 contracts: frontend performance.
 * - Heavy rarely-open components are lazy (own chunk, first-open download),
 *   never statically imported by ChatView / ChatPage / MessageBubble /
 *   ChatSidebar, so the chat-home bundle stays lean.
 * - No unconditional 1s tick re-rendering ChatView: the slow-mode countdown
 *   only ticks while a countdown is actually running.
 * - MessageBubble is memoised on data props; ChatView only passes the full
 *   message list (gameMsgs) to game cards.
 * - Bootstrap grid CSS is replaced by the six classes actually used.
 * - Service worker: static assets cache-first/SWR, API network-only.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const chatView = read('src/components/ChatView.tsx')
const chatPage = read('src/pages/ChatPage.tsx')
const bubble = read('src/components/MessageBubble.tsx')
const sidebar = read('src/components/ChatSidebar.tsx')
const main = read('src/main.tsx')
const sw = read('public/app-sw.js')

const staticImport = (src: string, mod: string) =>
  new RegExp(`^import[^\\n]*from '\\./${mod}'`, 'm').test(src) ||
  new RegExp(`^import[^\\n]*from '\\.\\./components/${mod}'`, 'm').test(src)

describe('Phase 42 lazy splits', () => {
  it('ChatView lazy-loads panels/dialogs/cards, no static imports', () => {
    for (const mod of ['WallpaperPanel', 'PollPanel', 'EventPanel', 'PassportModal',
      'OnboardingPanel', 'AiArtDialog', 'IcebreakerSheet', 'LuckyDraw', 'ReportDialog', 'ChessGame']) {
      expect(staticImport(chatView, mod), mod).toBe(false)
    }
    for (const name of ['WallpaperPanel', 'PollCard', 'EventCard', 'PassportModal',
      'OnboardingChecklist', 'AiArtDialog', 'IcebreakerSheet', 'LuckyDraw', 'ReportDialog']) {
      expect(chatView).toContain(`const ${name} = lazy(`)
    }
    // Poll/event cards still render in-flow when such a message is present.
    expect(chatView).toContain('<PollCard ')
    expect(chatView).toContain('<EventCard ')
    // Onboarding checklist chunk only mounts for empty accounts.
    expect(chatView).toContain('hasNoConversations && (')
  })

  it('ChatPage lazy-loads search/info/onboarding/report, mounts search only while open', () => {
    for (const mod of ['GlobalSearch', 'MessageInfo', 'OnboardingPanel', 'ReportDialog']) {
      expect(staticImport(chatPage, mod), mod).toBe(false)
      expect(chatPage).toContain(`const ${mod} = lazy(`)
    }
    expect(chatPage).toContain('{showSearch && (')
    // isOnboarded comes from the util, not the heavy panel module.
    expect(chatPage).toContain("import { isOnboarded } from '../utils/invite'")
  })

  it('MessageBubble lazy-loads games/live-location/map/info', () => {
    for (const mod of ['TicTacToeGame', 'ConnectFour', 'ChessGame', 'TruthOrDareGame',
      'WatchTogether', 'LiveLocationCard', 'MapEmbed', 'MessageInfo']) {
      expect(staticImport(bubble, mod), mod).toBe(false)
    }
    for (const name of ['TicTacToeGame', 'RpsGame', 'ConnectFourGame', 'ChessGame',
      'TruthOrDareGame', 'WatchTogether', 'LiveLocationCard', 'MapEmbed', 'MessageInfo']) {
      expect(bubble).toContain(`const ${name} = lazy(`)
    }
  })

  it('challenge prefixes in MessageBubble match the game modules', () => {
    const cases: Array<[string, string]> = [
      ['src/components/TicTacToeGame.tsx', '🎮TTT:new'],
      ['src/components/RockPaperScissors.tsx', '🎮RPS:new'],
      ['src/components/ConnectFour.tsx', '🎮C4:new'],
      ['src/components/ChessGame.tsx', '🎮CHESS:new'],
    ]
    for (const [file, prefix] of cases) {
      expect(read(file)).toContain(prefix)
      expect(bubble).toContain(`startsWith('${prefix}')`)
    }
  })

  it('ChatSidebar lazy-loads sub-panels and the new-chat sheet', () => {
    for (const mod of ['ContactsPanel', 'SavedMessagesPanel', 'BroadcastPanel',
      'MemoriesPanel', 'CatchUpPanel', 'PredictionsPanel']) {
      expect(staticImport(sidebar, mod), mod).toBe(false)
      expect(sidebar).toContain(`const ${mod} = lazy(`)
    }
    expect(sidebar).toContain('const NewChatSheet = lazy(')
    expect(sidebar).toContain('{sheet.open && (')
    // Chat home itself (list + assistive ball) stays eager/unchanged.
    expect(sidebar).toContain("import { ConversationList } from './ConversationList'")
    expect(sidebar).toContain("import { AssistiveBall } from './AssistiveBall'")
  })
})

describe('Phase 42 render cost', () => {
  it('no unconditional 1s tick in ChatView', () => {
    expect(chatView).toContain('slowTickNeeded')
    expect(chatView).toContain('if (!slowTickNeeded) return')
    // The only 1000ms interval is the gated slow-mode countdown.
    const intervals = chatView.match(/setInterval\([\s\S]*?,\s*\d+\)/g) || []
    const oneSecond = intervals.filter((i) => i.includes('1000'))
    expect(oneSecond).toHaveLength(1)
    expect(oneSecond[0]).toContain('setNowTick')
  })

  it('MessageBubble is memoised on data props; gameMsgs only for game cards', () => {
    expect(bubble).toContain('export const MessageBubble = memo(MessageBubbleInner,')
    expect(bubble).toContain('prev.msg === next.msg')
    expect(bubble).toContain('prev.gameMsgs === next.gameMsgs')
    expect(chatView).toContain('gameMsgs={isGameCardMsg(msg) ? currentMsgs : undefined}')
  })

  it('non-critical images are lazy/async', () => {
    expect(bubble).toContain('sender_avatar} alt="" loading="lazy" decoding="async"')
    expect(bubble).toContain('contact.avatar_url} alt="" loading="lazy" decoding="async"')
    const convList = read('src/components/ConversationList.tsx')
    expect(convList).toContain('loading="lazy" decoding="async"')
    expect(convList).toContain('export const ConversationItem = memo(')
  })
})

describe('Phase 42 CSS + service worker', () => {
  it('bootstrap grid replaced by the used classes only', () => {
    expect(main).not.toContain('bootstrap/dist/css')
    expect(main).toContain("import './grid.css'")
    expect(main.indexOf("import './grid.css'")).toBeLessThan(main.indexOf("import './index.css'"))
    const grid = read('src/grid.css')
    for (const cls of ['.row', '.g-0', '.col-12', '.col-lg-4', '.col-lg-8', '.col-xl-3', '.col-xl-9']) {
      expect(grid).toContain(cls)
    }
    expect(grid.length).toBeLessThan(3000)
  })

  it('service worker: API network-only, code cache-first, static SWR', () => {
    expect(sw).toContain("url.pathname.startsWith('/api/')")
    expect(sw).toContain('fetchCodeAsset')
    expect(sw).toContain('isStaticAsset')
    expect(sw).toContain('jpe?g')
  })
})
