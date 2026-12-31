/**
 * Phase 48 part A — honest error states.
 * A failed load must never look like an empty/none result, and a
 * destructive action must only report success after the server confirms.
 * The api envelope contract is exercised for real (mock adapter);
 * panel shapes follow the existing source-contract style.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import api, { sessionsApi } from '../../services/api'

const read = (path: string) => readFileSync(path, 'utf8')
const apiSrc = read('src/services/api.ts')
const status = read('src/components/StatusPanel.tsx')
const group = read('src/components/GroupPanel.tsx')
const calls = read('src/components/CallsPanel.tsx')
const kbai = read('src/pages/KBAIPage.tsx')
const chatView = read('src/components/ChatView.tsx')
const agent = read('src/components/AgentPanel.tsx')
const confirmDialog = read('src/components/ConfirmDialog.tsx')

const realAdapter = api.defaults.adapter
function respondWith(data: any) {
  ;(api.defaults as any).adapter = async (config: any) => ({
    data, status: 200, statusText: 'OK', headers: {}, config,
  })
}
afterEach(() => { (api.defaults as any).adapter = realAdapter })

describe('Phase 48 api envelope interceptor', () => {
  it('non-auth 200 success===false rejects with the server message and response', async () => {
    respondWith({ success: false, message: 'Group is full' })
    await expect(api.get('/api/groups/1/invite')).rejects.toMatchObject({
      message: 'Group is full',
      response: { status: 200, data: { success: false, message: 'Group is full' } },
    })
  })

  it('falls back to Request failed when the envelope has no message', async () => {
    respondWith({ success: false })
    await expect(api.post('/api/status', {})).rejects.toThrow('Request failed')
  })

  it('auth prefixes are exempt so login errors still read the envelope', async () => {
    respondWith({ success: false, message: 'Invalid credentials' })
    await expect(api.post('/api/auth/login', {})).resolves.toMatchObject({
      data: { success: false, message: 'Invalid credentials' },
    })
    await expect(api.post('/api/auth/forgot-password', {})).resolves.toMatchObject({
      data: { success: false },
    })
    expect(apiSrc).toContain('NO_REFRESH_PREFIXES.some((p) => url.includes(p))')
  })

  it('success envelopes and non-envelope bodies pass through untouched', async () => {
    respondWith({ success: true, data: [1, 2] })
    await expect(api.get('/api/calls/links')).resolves.toMatchObject({ data: { success: true } })
    respondWith('plain export text')
    await expect(api.get('/api/conversations/1/export?format=txt')).resolves.toMatchObject({
      data: 'plain export text',
    })
  })

  it('sessionsApi.logoutOthers keeps its envelope contract on list failure', async () => {
    respondWith({ success: false, message: 'Sessions unavailable' })
    await expect(sessionsApi.logoutOthers()).resolves.toEqual({
      success: false, message: 'Sessions unavailable',
    })
  })
})

describe('Phase 48 StatusPanel', () => {
  it('Close Friends load failure keeps the null sentinel with error + Retry', () => {
    expect(status).toContain('useState<number[] | null>(null)')
    expect(status).toContain('.catch(() => setCfLoadError(true))')
    expect(status).not.toContain('setCloseFriendIds([])')
    expect(status).toContain('Close Friends could not be loaded. Your saved list has not been changed.')
    expect(status).toContain('Retry loading Close Friends')
    expect(status).toContain('onClick={loadCloseFriends}')
  })

  it('Edit/Save Close Friends are disabled until the list has loaded', () => {
    expect(status).toContain('disabled={closeFriendIds === null}')
    expect(status).toContain('disabled={cfSaving || closeFriendIds === null}')
    expect(status).toContain('if (cfSaving || closeFriendIds === null) return')
  })

  it('status delete uses the shared ConfirmDialog naming the status, Cancel first', () => {
    expect(status).toContain("import { ConfirmDialog } from './ConfirmDialog'")
    expect(status).not.toContain('confirm(')
    expect(status).toContain('title={`Delete “${pendingDelete.title}”?`}')
    expect(status).toContain('confirmLabel="Delete status"')
    expect(status).toContain('setPendingDelete({ id: s.id, title: statusTitle(s) })')
    // Cancel is the auto-focused first button in the shared dialog.
    expect(confirmDialog.indexOf('autoFocus')).toBeLessThan(confirmDialog.indexOf('confirmLabel}'))
    expect(confirmDialog).toContain('Cancel')
  })

  it('only a confirmed delete toasts success and refreshes', () => {
    const confirm = status.slice(status.indexOf('const confirmDelete'), status.indexOf('const handleRepost'))
    expect(confirm.indexOf('await statusApi.del(id)')).toBeLessThan(confirm.indexOf("toast('Status deleted', 'success')"))
    expect(confirm).toContain('setPendingDelete(null)')
    expect(confirm).toContain("toast('Could not delete it. Try again.', 'error')")
  })
})

describe('Phase 48 GroupPanel', () => {
  it('invite token is tri-state: unknown/error is not none, with Retry', () => {
    expect(group).toContain('useState<string|null|undefined>(undefined)')
    expect(group).toContain('.catch(()=> { if (seq === inviteLoadSeq.current) setInviteError(true) })')
    expect(group).not.toContain('.catch(()=> setInviteToken(null))')
    expect(group).toContain('we do not know whether one already exists')
    expect(group).toContain('Creating a new link would stop any existing link working.')
    expect(group).toContain('onClick={loadInvite}')
  })

  it('create/regenerate invite is disabled until the token state is known', () => {
    expect(group).toContain('if (!canManage || inviteToken === undefined) return')
    expect(group).toContain('<button disabled className="kz29-cta w-full text-sm flex items-center justify-center gap-1.5 disabled:opacity-50"><Link2 className="w-4 h-4"/>Create invite link</button>')
  })

  it('block state unknown disables the toggle and shows the load error', () => {
    expect(group).toContain('useState<boolean|null>(null)')
    expect(group).toContain('.catch(()=> { if (seq === blockLoadSeq.current) setBlockError(true) })')
    expect(group).toContain('disabled={blocked === null}')
    expect(group).toContain('if (!otherMember || blocked === null) return')
    expect(group).toContain('Block status could not be loaded.')
    expect(group).toContain('Checking block status…')
    expect(group).toContain('onClick={loadBlockState}')
  })
})

describe('Phase 48 CallsPanel call links', () => {
  it('load error shows Retry and keeps the section visible for revoke', () => {
    expect(calls).toContain('.catch(() => setLinksError(true))')
    expect(calls).toContain('{(links.length > 0 || linksError) && (')
    expect(calls).toContain('Your call links could not be loaded, so this list may be incomplete.')
    expect(calls).toContain('onClick={loadLinks}>Retry</button>')
    expect(calls).toContain('aria-label={`Revoke ${link.call_type} call link')
  })
})

describe('Phase 48 KBAIPage clear', () => {
  it('only clears locally on confirmed success or 404; failure keeps messages + error', () => {
    const clear = kbai.slice(kbai.indexOf('const clearChat'), kbai.indexOf('const sendImage'))
    expect(clear).toContain('await agentApi.removeConversation(agentConvId)')
    expect(clear).toContain("if (e?.response?.status !== 404)")
    expect(clear).toContain('Could not delete that chat. Your messages are still here — try again.')
    // The failure branch returns before any local wipe.
    expect(clear.indexOf('setClearError(')).toBeLessThan(clear.indexOf('setMessages([])'))
    expect(clear).not.toContain('Still clear locally')
    expect(kbai).toContain('{clearError && <p role="alert" className="ai-note">{clearError}</p>}')
  })
})

describe('Phase 48 search errors', () => {
  it('ChatView search failure is distinct from no-results, with Retry', () => {
    expect(chatView).toContain('catch { setSearchResults([]); setSearchError(true) }')
    expect(chatView).toContain('Search could not be completed. This does not mean there are no matches.')
    expect(chatView).toContain('aria-label="Retry search"')
    expect(chatView).toContain('!searchLoading && !searchError && searched && searchResults.length === 0')
    expect(chatView).toContain('No messages match')
  })

  it('AgentPanel code search failure is distinct from no-matches, with Retry', () => {
    expect(agent).toContain('setCodeError(true)')
    expect(agent).toContain('Code search could not be completed. This does not mean there are no matches.')
    expect(agent).toContain('aria-label="Retry code search"')
    expect(agent).toContain(') : codeError ? (')
    expect(agent).toContain('No code matches found.')
  })
})
