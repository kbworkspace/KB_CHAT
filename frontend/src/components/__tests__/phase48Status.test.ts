/**
 * Phase 48 Status bug fixes — regression contracts.
 * Panel/viewer shapes follow the existing source-contract style:
 * each assertion pins the guard that prevents the named bug.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const panel = readFileSync('src/components/StatusPanel.tsx', 'utf8')
const viewer = readFileSync('src/components/StatusViewer.tsx', 'utf8')

describe('Phase 48 StatusPanel contacts picker', () => {
  it('loaded sentinel stops empty/error refetch loops, with Retry', () => {
    expect(panel).toContain('const [contactsLoaded, setContactsLoaded] = useState(false)')
    expect(panel).toContain('const [contactsError, setContactsError] = useState(false)')
    expect(panel).toContain('contactsLoaded || contactsLoading || contactsError) return')
    expect(panel).toContain('setContacts(normalizePeople(r.data)); setContactsLoaded(true)')
    expect(panel).toContain('.catch(() => setContactsError(true))')
    expect(panel).toContain('People could not be loaded.')
    expect(panel).toContain('onClick={loadContacts}')
    // The old loop trigger is gone.
    expect(panel).not.toContain('contacts.length > 0 || contactsLoading) return')
  })

  it('paper-plane contacts use the same sentinel, not length', () => {
    expect(panel).toContain('if (!sendOpen || contactsLoaded || contactsError) return')
    expect(panel).not.toContain('if (!sendOpen || contacts.length > 0) return')
    expect(panel).toContain('onClick={loadPlaneContacts}')
  })
})

describe('Phase 48 StatusPanel my-status fallback + archive error', () => {
  it('feed.my_status shows until /my actually loads', () => {
    expect(panel).toContain('const myList: StatusLike[] = myLoaded ? myFull : feed.my_status')
    expect(panel).toContain('if (m.success) { setMyFull(m.data || []); setMyLoaded(true) }')
    expect(panel).not.toContain('myFull.length > 0 || !loading ? myFull : feed.my_status')
  })

  it('archive failure is a distinct error row with Retry', () => {
    expect(panel).toContain('const [archiveError, setArchiveError] = useState(false)')
    expect(panel).toContain('catch { setArchiveError(true) }')
    expect(panel).toContain('archive.length > 0 || archiveError')
    expect(panel).toContain('Your archive could not be loaded')
  })
})

describe('Phase 48 StatusPanel composer file handling', () => {
  it('tab switch clears a mismatched file and resets the input', () => {
    expect(panel).toContain('const switchTab = (id: ComposerTab) => {')
    expect(panel).toContain("if (id !== tab) { setFile(null); if (fileRef.current) fileRef.current.value = '' }")
    expect(panel).toContain('onClick={() => switchTab(id)}')
  })

  it('same file is reselectable: input value cleared after pick/remove', () => {
    expect(panel).toContain("onChange={(e) => { pickFile(e.target.files?.[0] || null); e.target.value = '' }}")
    expect(panel).toContain("const clearFile = () => { setFile(null); if (fileRef.current) fileRef.current.value = '' }")
  })

  it('client size/type guard matches the backend limits', () => {
    expect(panel).toContain('const MAX_STATUS_BYTES = 10 * 1024 * 1024')
    expect(panel).toContain("['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)")
    expect(panel).toContain("['mp4', 'webm'].includes(ext)")
    expect(panel).toContain('That file is over 10 MB. Choose a smaller one.')
    expect(panel).toContain('That voice note is over 10 MB.')
  })
})

describe('Phase 48 StatusPanel honest error states', () => {
  it('feed error does not also render the empty state', () => {
    expect(panel).toContain('!loadError && fresh.length === 0 && seen.length === 0 && mutedGroups.length === 0')
  })

  it('paper planes load error has Retry and is not fake-empty', () => {
    expect(panel).toContain('catch { setLoadError(true) } finally { setLoaded(true) }')
    expect(panel).toContain('Paper Planes could not be loaded')
    expect(panel).toContain('loaded && !loadError && inbox.length === 0 && sent.length === 0')
    expect(panel).not.toContain('honest empty state below')
  })

  it('feather load failure is honest with Retry, dismissal respected', () => {
    expect(panel).toContain('const [loadFailed, setLoadFailed] = useState(false)')
    expect(panel).toContain(".catch(() => setLoadFailed(true))")
    expect(panel).toContain("Today's feather could not be loaded.")
    expect(panel).toContain('onClick={loadToday}')
    expect(panel).not.toContain('card simply stays hidden offline')
  })

  it('other trash buttons disable while a delete is in flight', () => {
    expect(panel.match(/disabled=\{deletingId != null\}/g)?.length).toBe(2)
    expect(panel).not.toContain('disabled={deletingId === s.id}')
  })
})

describe('Phase 48 StatusViewer media + duration', () => {
  it('pause/play drives the media element via ref', () => {
    expect(viewer).toContain('const mediaRef = useRef<HTMLMediaElement | null>(null)')
    expect(viewer).toContain('if (paused) el.pause()')
    expect(viewer).toContain("else void el.play()?.catch(")
    expect(viewer.match(/ref=\{\(el\) => \{ mediaRef\.current = el \}\}/g)?.length).toBe(2)
  })

  it('duration comes from metadata/onEnded, fixed caps are fallback only', () => {
    expect(viewer).toContain('const duration = mediaDurationMs ?? DURATIONS[cur.media_type] ?? DEFAULT_DURATION')
    expect(viewer.match(/onLoadedMetadata=/g)?.length).toBe(2)
    expect(viewer).toContain('if (Number.isFinite(d) && d > 0) setMediaDurationMs(d * 1000)')
    expect(viewer.match(/onEnded=\{\(\) => \{ if \(currentIdRef\.current === cur\.id\) goNext\(\) \}\}/g)?.length).toBe(2)
    expect(viewer).toContain('setMediaDurationMs(null)')
  })

  it('native play/pause syncs back, guarded to the current status', () => {
    expect(viewer).toContain('if (currentIdRef.current === cur.id) setPaused(false)')
    expect(viewer).toContain('if (currentIdRef.current === cur.id && !e.currentTarget.ended) setPaused(true)')
  })
})

describe('Phase 48 StatusViewer keyboard + races', () => {
  it('arrows/Escape do not hijack the reply input', () => {
    expect(viewer).toContain(
      "if (t && (/INPUT|TEXTAREA|SELECT/.test(t.tagName || '') || t.isContentEditable)) return",
    )
  })

  it('reply/reaction completion only applies to the same status', () => {
    expect(viewer).toContain('const statusId = cur.id')
    expect(viewer).toContain('if (currentIdRef.current !== statusId) return')
    expect(viewer).toContain('if (currentIdRef.current === statusId) setReplyState(\'error\')')
    // Draft wipe happens only after the same-status check.
    const replyBlock = viewer.slice(viewer.indexOf('const sendReply'), viewer.indexOf('const sendReaction'))
    expect(replyBlock.indexOf('currentIdRef.current !== statusId'))
      .toBeLessThan(replyBlock.indexOf("setReply('')"))
  })

  it('paused resets on status change except reduced-motion', () => {
    expect(viewer).toContain('setPaused(reducedMotion()')
    expect(viewer).toContain("window.matchMedia?.('(prefers-reduced-motion: reduce)')")
  })

  it('pointer handlers ignore native controls and stickers', () => {
    expect(viewer).toContain(
      "if ((e.target as HTMLElement).closest('video, audio, a, button, .status-stage-stickers')) return",
    )
    expect(viewer.match(/onPointerDown=\{\(e\) => e\.stopPropagation\(\)\}/g)?.length).toBe(3)
    expect(viewer.match(/onPointerUp=\{\(e\) => e\.stopPropagation\(\)\}/g)?.length).toBe(3)
  })

  it('startIndex clamps and an empty queue closes', () => {
    expect(viewer).toContain(
      'Math.min(Math.max(startIndex, 0), Math.max(statuses.length - 1, 0))',
    )
    expect(viewer).toContain('if (statuses.length === 0) {')
    expect(viewer).toContain('closedEmptyRef.current = true; onClose()')
    expect(viewer).toContain('else if (idx > statuses.length - 1) setIdx(statuses.length - 1)')
  })
})
