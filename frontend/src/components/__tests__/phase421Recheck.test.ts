/** Phase 42.1 re-check fixes: cached panels, open-at-top Agent/AI,
 *  icon-only Refresh pill, chat opens pinned to bottom. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
const read = (p: string) => readFileSync(p, 'utf8')
const comm = read('src/components/CommunitiesPanel.tsx')
const chan = read('src/components/ChannelsPanel.tsx')
const agent = read('src/components/AgentPanel.tsx')
const ai = read('src/pages/KBAIPage.tsx')
const sidebar = read('src/components/ChatSidebar.tsx')
const css = read('src/index.css')
const chatView = read('src/components/ChatView.tsx')

describe('Phase 42.1', () => {
  it('Communities/Channels reopen from module cache, no skeleton refetch', () => {
    // Phase 46: caches moved to the shared panel cache (prefetchable);
    // seeding / no-skeleton behaviour is unchanged.
    expect(comm).toContain("getPanelCache<CommunitiesCache>('communities'")
    expect(comm).toContain('useState(() => !cached)')
    expect(chan).toContain("getPanelCache<ChannelsCache>('channels'")
    expect(chan).toContain('useState(() => !cached)')
    expect(chan).toContain("if (!refresh && !getPanelCache('channels', user?.id ?? null)) setLoading(true)")
  })
  it('Agent/AI open at top, follow only after sending', () => {
    expect(agent).toContain('engagedRef')
    expect(agent).toContain('scrollRef.current.scrollTop = 0')
    expect(ai).toContain('nearBottomRef = useRef(false)')
    expect(ai).toContain('land at the top on open')
  })
  it('Refresh pill is icon-only 44px, search keeps its width', () => {
    expect(sidebar).toContain('sr-only')
    expect(css).toContain('.sidebar-refresh-btn { width: 44px')
  })
  it('chat opens pinned to bottom until user scrolls', () => {
    expect(chatView).toContain('initialBottomRef')
    expect(chatView).toContain('[0, 100, 350, 800, 1500]')
    expect(chatView).toContain('onWheel=')
  })
})
