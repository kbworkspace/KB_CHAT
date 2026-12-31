import axios from 'axios'
import {
  clearAccessToken,
  clearStoredRefreshToken,
  configureSessionAuth,
  getAccessToken,
  getStoredRefreshToken,
  refreshAccessToken,
  setStoredRefreshToken,
} from './session'
import { maybeCompressForUpload } from '../utils/mediaQuality'

// Production backend origin. The native Android shell (Capacitor) serves the
// SPA from a local origin, so relative API URLs would resolve to the device
// itself — in the app we must talk to production over absolute URLs.
export const PROD_ORIGIN = 'https://kb-chat-1.onrender.com'

export function isNativeApp(): boolean {
  try {
    const cap = (window as any)?.Capacitor
    return !!cap?.isNativePlatform?.()
  } catch {
    return false
  }
}

const nativePlatformHeaders = isNativeApp()
  ? { 'X-Client-Platform': 'native' }
  : undefined

const api = axios.create({
  baseURL: isNativeApp()
    ? (import.meta.env.VITE_API_URL || PROD_ORIGIN)
    : (import.meta.env.VITE_API_URL || ''),
  headers: { 'Content-Type': 'application/json', ...nativePlatformHeaders },
  // Cookies carry the refresh session (kb_refresh is HttpOnly); the SPA must
  // send them on /api/auth/refresh and accept Set-Cookie on login/refresh.
  withCredentials: true,
  // Half-dead mobile connections can hang a request forever (and the UI
  // with it). Free-tier cold starts can exceed 25s, so allow 60s before
  // surfacing a retryable error instead.
  timeout: 60000,
})

// Refresh transport without interceptors: going through `api` here would
// recurse into the 401 handler below.
const rawApi = axios.create({
  baseURL: isNativeApp()
    ? (import.meta.env.VITE_API_URL || PROD_ORIGIN)
    : (import.meta.env.VITE_API_URL || ''),
  headers: { 'Content-Type': 'application/json', ...nativePlatformHeaders },
  withCredentials: true,
  timeout: 60000,
})

function handleAuthFailure() {
  try {
    localStorage.removeItem('kb_user')
    localStorage.removeItem('kb_token') // legacy residue (never written anymore)
  } catch {}
  clearStoredRefreshToken()
  clearAccessToken()
  // Kill the in-memory session too: clearing storage alone leaves the
  // auth-store `user` intact, so the route guard stays satisfied and the
  // user is stuck in a dead chat shell ("No conversations yet" with
  // every request 401ing) instead of landing on /login. Dynamic import
  // keeps this cycle-free (store/auth imports this module).
  import('../store/auth').then((m) => {
    try {
      m.useAuthStore.getState().setUser(null)
      m.useAuthStore.getState().setToken(null)
    } catch {}
  }).catch(() => {})
  // don't redirect if already on a public page
  try {
    const p = window.location.pathname
    if (!p.includes('/login') && p !== '/') {
      window.location.href = '/login'
    }
  } catch {}
}

// Native (Capacitor) refresh persistence (OD-4): the access token stays
// memory-only, but the refresh token must survive an app restart. WebView
// cookies don't (cross-origin), so the shell persists it in localStorage
// and sends it via the refresh body. Web: storage stays null (cookie only).
const nativeRefreshTokenStorage = isNativeApp()
  ? {
      get: () => {
        try {
          return localStorage.getItem('kb_refresh_token')
        } catch {
          return null
        }
      },
      set: (t: string) => {
        try {
          localStorage.setItem('kb_refresh_token', t)
        } catch {}
      },
      clear: () => {
        try {
          localStorage.removeItem('kb_refresh_token')
        } catch {}
      },
    }
  : null

// Phase 44: /api/auth/refresh already returns the user; stash it so boot
// init skips the serial /api/auth/me round-trip before first paint.
let lastRefreshUser: any = null
export function getLastRefreshUser(): any { return lastRefreshUser }

configureSessionAuth({
  refreshTokenStorage: nativeRefreshTokenStorage,
  fetchRefresh: async () => {
    try {
      const stored = getStoredRefreshToken()
      const r = await rawApi.post(
        '/api/auth/refresh',
        stored ? { refresh_token: stored } : {}
      )
      lastRefreshUser = r.data?.data?.user ?? null
      const t = r.data?.data?.access_token
      const rotated = r.data?.data?.refresh_token
      if (typeof rotated === 'string' && rotated) {
        setStoredRefreshToken(rotated)
      }
      return typeof t === 'string' && t ? t : null
    } catch (e: any) {
      // A definitively rejected token will never work again — drop it so
      // boot doesn't retry it forever. Transient failures (network/503)
      // keep the stored token for the next attempt.
      if (e?.response?.status === 401) clearStoredRefreshToken()
      return null
    }
  },
  onAuthFailure: handleAuthFailure,
})

// Auth endpoints must never trigger the refresh flow themselves: a 401 here
// is an answer (bad credentials), not a stale token.
const NO_REFRESH_PREFIXES = [
  '/api/auth/login',
  '/api/auth/signup',
  '/api/auth/verify-login',
  '/api/auth/firebase',
  '/api/auth/google',
  '/api/auth/refresh',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/verify-email',
  '/api/auth/send-verification',
]

api.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

api.interceptors.response.use(
  (res) => {
    // Phase 48: a 200 envelope with success===false is a failure, not
    // data. Reject it (carrying the response, so e.response.data.message
    // readers keep working) instead of letting callers mistake it for an
    // empty/none result. Auth prefixes are exempt: login/signup/verify
    // flows read the envelope themselves to show the server's message.
    const url: string = (res.config as any)?.url || ''
    const isAuthPath = NO_REFRESH_PREFIXES.some((p) => url.includes(p))
    if (!isAuthPath && res.data && typeof res.data === 'object' && res.data.success === false) {
      const err: any = new Error(
        typeof res.data.message === 'string' && res.data.message ? res.data.message : 'Request failed',
      )
      err.response = res
      err.config = res.config
      return Promise.reject(err)
    }
    // Native login/signup/verify responses carry the refresh token in the
    // body (OD-4); persist it so the session survives an app restart.
    // Web responses never carry it (HttpOnly cookie transport), and
    // setStoredRefreshToken is a no-op without native storage.
    const rt = res.data?.data?.refresh_token
    if (typeof rt === 'string' && rt) setStoredRefreshToken(rt)
    return res
  },
  async (err) => {
    const config = err.config as any
    const status = err.response?.status
    const url: string = config?.url || ''
    const isAuthPath = NO_REFRESH_PREFIXES.some((p) => url.includes(p))
    if (status === 401 && config && !config._retried && !isAuthPath) {
      config._retried = true
      const token = await refreshAccessToken()
      if (token) {
        config.headers = config.headers || {}
        config.headers.Authorization = `Bearer ${token}`
        return api(config)
      }
      // Refresh failed: handleAuthFailure already ran via the session module.
      return Promise.reject(err)
    }
    return Promise.reject(err)
  }
)

export default api

// Public runtime config (no auth needed). Values that can't be baked into
// the Docker-built bundle are fetched here at runtime.
export const configApi = {
  get: () => api.get('/api/config').then(r=>r.data),
}

let giphyKey: string | null | undefined
async function getGiphyKey(): Promise<string | null> {
  if (giphyKey !== undefined) return giphyKey
  try {
    const cfg = await configApi.get().catch(() => null)
    const k: unknown = cfg?.data?.giphyApiKey
    giphyKey = typeof k === 'string' && k ? k : null
  } catch {
    giphyKey = null
  }
  return giphyKey
}

// GIPHY search (public client key served via /api/config). Direct browser
// calls — no backend hop. Throws when unconfigured so pickers can explain.
export const giphyApi = {
  key: getGiphyKey,
  trending: async (limit = 24) => {
    const key = await getGiphyKey()
    if (!key) throw new Error('GIFs not configured')
    const r = await fetch(`https://api.giphy.com/v1/gifs/trending?api_key=${key}&limit=${limit}&rating=g`)
    if (!r.ok) throw new Error('GIF service error')
    return r.json()
  },
  search: async (q: string, limit = 24) => {
    const key = await getGiphyKey()
    if (!key) throw new Error('GIFs not configured')
    const r = await fetch(`https://api.giphy.com/v1/gifs/search?api_key=${key}&q=${encodeURIComponent(q)}&limit=${limit}&rating=g`)
    if (!r.ok) throw new Error('GIF service error')
    return r.json()
  },
}

// helpers
export const authApi = {
  signup: (data:any) => api.post('/api/auth/signup', data).then(r=>r.data),
  login: (data:any) => api.post('/api/auth/login', data).then(r=>r.data),
  google: (credential:string) => api.post('/api/auth/google', { credential }).then(r=>r.data),
  firebase: (idToken:string) => api.post('/api/auth/firebase', { id_token: idToken }).then(r=>r.data),
  me: () => api.get('/api/auth/me').then(r=>r.data),
  logout: () => api.post('/api/auth/logout').then(r=>r.data),
  forgotPassword: (email:string) => api.post('/api/auth/forgot-password', { email }).then(r=>r.data),
  resetPassword: (token:string, newPassword:string) => api.post('/api/auth/reset-password', { token, new_password: newPassword }).then(r=>r.data),
  verifyEmail: (email:string, code:string) => api.post('/api/auth/verify-email', { email, code }).then(r=>r.data),
  verifyLogin: (email:string, code:string) => api.post('/api/auth/verify-login', { email, code }).then(r=>r.data),
  sendVerification: (email:string) => api.post('/api/auth/send-verification', { email }).then(r=>r.data),
  refresh: () => rawApi.post('/api/auth/refresh').then(r=>r.data),
}

export const usersApi = {
  search: (q:string, signal?:AbortSignal) => api.get(`/api/users/search?q=${encodeURIComponent(q)}`, { signal }).then(r=>r.data),
  getByUsername: (u:string) => api.get(`/api/users/${encodeURIComponent(u)}`).then(r=>r.data),
  updateMe: (data:any) => api.patch('/api/users/me', data).then(r=>r.data),
  // Phase 17 account deletion: password for local accounts, typed
  // username as confirmation (the server checks whichever applies).
  deleteMe: (data:{password?:string|null, confirmation:string}) =>
    api.delete('/api/users/me', { data }).then(r=>r.data),
  leaderboard: (scope: 'global' | 'friends' = 'global', period: 'weekly' | 'monthly' | 'all' = 'weekly', category: 'messages' | 'reactions' = 'messages') =>
    api.get(`/api/users/leaderboard?scope=${scope}&period=${period}&category=${category}`).then(r=>r.data),
  setLeaderboardHidden: (hidden: boolean) => api.patch('/api/users/leaderboard/visibility', { hidden }).then(r=>r.data),
}

export const convApi = {
  list: (search?:string, opts?:{include_archived?:boolean, filter?:string}, signal?:AbortSignal) => {
    const q=new URLSearchParams()
    if (search) q.set('search', search)
    if (opts?.include_archived) q.set('include_archived','true')
    if (opts?.filter) q.set('filter', opts.filter)
    const s=q.toString()
    return api.get(`/api/conversations${s?`?${s}`:''}`, { signal }).then(r=>r.data)
  },
  create: (data:any) => api.post('/api/conversations', data).then(r=>r.data),
  get: (id:number) => api.get(`/api/conversations/${id}`).then(r=>r.data),
  delete: (id:number) => api.delete(`/api/conversations/${id}`).then(r=>r.data),
  markRead: (id:number, lastId?:number) => api.post(`/api/conversations/${id}/read`, { last_message_id: lastId }).then(r=>r.data),
  markUnread: (id:number) => api.post(`/api/conversations/${id}/unread`).then(r=>r.data),
  updateGroup: (id:number, data:any) => api.patch(`/api/conversations/groups/${id}`, data).then(r=>r.data),
  addMembers: (id:number, data:any) => api.post(`/api/conversations/groups/${id}/members`, data).then(r=>r.data),
  removeMember: (cid:number, uid:number) => api.delete(`/api/conversations/groups/${cid}/members/${uid}`).then(r=>r.data),
  setMemberRole: (cid:number, uid:number, role:'admin'|'member') => api.patch(`/api/conversations/groups/${cid}/members/${uid}`, {role}).then(r=>r.data),
  transferOwnership: (cid:number, user_id:number) => api.post(`/api/conversations/groups/${cid}/transfer`, {user_id}).then(r=>r.data),
  setDisappearing: (cid:number, seconds:number|null) => api.patch(`/api/conversations/${cid}/disappearing`, {seconds}).then(r=>r.data),
  // Phase 28: media/links/docs/voice counts for Contact/Group info.
  mediaSummary: (cid:number) => api.get(`/api/conversations/${cid}/media-summary`).then(r=>r.data),
  // Phase 37.1: all chat media for viewer prev/next navigation.
  media: (cid:number, beforeAttachmentId?:number) =>
    api.get(`/api/conversations/${cid}/media${beforeAttachmentId ? `?before_attachment_id=${beforeAttachmentId}` : ''}`).then(r=>r.data),
  pin: (id:number, pinned?:boolean) => api.post(`/api/conversations/${id}/pin`, {pinned}).then(r=>r.data),
  archive: (id:number, archived?:boolean) => api.post(`/api/conversations/${id}/archive`, {archived}).then(r=>r.data),
}

export const groupInviteApi = {
  get: (id:number) => api.get(`/api/groups/${id}/invite`).then(r=>r.data),
  create: (id:number) => api.post(`/api/groups/${id}/invite`).then(r=>r.data),
  disable: (id:number) => api.delete(`/api/groups/${id}/invite`).then(r=>r.data),
  join: (token:string) => api.post(`/api/groups/join/${encodeURIComponent(token)}`).then(r=>r.data),
}

export const broadcastApi = {
  list: (signal?:AbortSignal) => api.get(`/api/broadcasts`, { signal }).then(r=>r.data),
  create: (data:{name:string, member_usernames?:string[]}) => api.post(`/api/broadcasts`, data).then(r=>r.data),
  remove: (id:number) => api.delete(`/api/broadcasts/${id}`).then(r=>r.data),
  rename: (id:number, name:string) => api.patch(`/api/broadcasts/${id}`, {name}).then(r=>r.data),
  send: (id:number, content:string) => api.post(`/api/broadcasts/${id}/send`, {content}).then(r=>r.data),
  members: (id:number, signal?:AbortSignal) => api.get(`/api/broadcasts/${id}/members`, { signal }).then(r=>r.data),
  addMember: (id:number, data:{user_id?:number, username?:string}) => api.post(`/api/broadcasts/${id}/members`, data).then(r=>r.data),
  removeMember: (id:number, userId:number) => api.delete(`/api/broadcasts/${id}/members/${userId}`).then(r=>r.data),
}

export const communityApi = {
  list: () => api.get(`/api/communities`).then(r=>r.data),
  discover: (q:string='', opts?:{category?:string, tag?:string, sort?:string}) =>
    api.get(`/api/communities/discover`, { params: { q, ...(opts?.category ? {category:opts.category} : {}), ...(opts?.tag ? {tag:opts.tag} : {}), ...(opts?.sort ? {sort:opts.sort} : {}) } }).then(r=>r.data),
  detail: (id:number) => api.get(`/api/communities/${id}`).then(r=>r.data),
  join: (id:number) => api.post(`/api/communities/${id}/join`).then(r=>r.data),
  leave: (id:number) => api.post(`/api/communities/${id}/leave`).then(r=>r.data),
  create: (data:any) => api.post(`/api/communities`, data).then(r=>r.data),
  update: (id:number, data:any) => api.patch(`/api/communities/${id}`, data).then(r=>r.data),
  remove: (id:number) => api.delete(`/api/communities/${id}`).then(r=>r.data),
  addGroup: (id:number, conversation_id:number) => api.post(`/api/communities/${id}/groups`, {conversation_id}).then(r=>r.data),
  removeGroup: (id:number, convId:number) => api.delete(`/api/communities/${id}/groups/${convId}`).then(r=>r.data),
  announce: (id:number, content:string, media?:{media_url?:string, media_type?:string}) =>
    api.post(`/api/communities/${id}/announce`, {content, ...(media||{})}).then(r=>r.data),
  announcements: (id:number, limit:number = 50) => api.get(`/api/communities/${id}/announcements`, { params: { limit } }).then(r=>r.data),
  editAnnouncement: (id:number, annId:number, content:string) =>
    api.patch(`/api/communities/${id}/announcements/${annId}`, {content}).then(r=>r.data),
  deleteAnnouncement: (id:number, annId:number) =>
    api.delete(`/api/communities/${id}/announcements/${annId}`).then(r=>r.data),
  pinAnnouncement: (id:number, annId:number, pinned:boolean) =>
    api.post(`/api/communities/${id}/announcements/${annId}/pin`, {pinned}).then(r=>r.data),
  reactAnnouncement: (id:number, annId:number, emoji:string) =>
    api.post(`/api/communities/${id}/announcements/${annId}/reactions`, {emoji}).then(r=>r.data),
  members: (id:number, q:string='') => api.get(`/api/communities/${id}/members`, { params: q ? {q} : {} }).then(r=>r.data),
  approveMember: (id:number, userId:number) => api.post(`/api/communities/${id}/members/${userId}/approve`).then(r=>r.data),
  rejectMember: (id:number, userId:number) => api.post(`/api/communities/${id}/members/${userId}/reject`).then(r=>r.data),
  setMemberRole: (id:number, userId:number, role:string) => api.patch(`/api/communities/${id}/members/${userId}`, {role}).then(r=>r.data),
  removeMember: (id:number, userId:number) => api.delete(`/api/communities/${id}/members/${userId}`).then(r=>r.data),
  transfer: (id:number, user_id:number) => api.post(`/api/communities/${id}/transfer`, {user_id}).then(r=>r.data),
  getInvite: (id:number) => api.get(`/api/communities/${id}/invite`).then(r=>r.data),
  createInvite: (id:number, data:{expires_days?:number|null, max_uses?:number|null}={}) =>
    api.post(`/api/communities/${id}/invite`, data).then(r=>r.data),
  revokeInvite: (id:number) => api.delete(`/api/communities/${id}/invite`).then(r=>r.data),
  invitePreview: (code:string) => api.get(`/api/communities/invite/${encodeURIComponent(code)}`).then(r=>r.data),
  joinInvite: (code:string) => api.post(`/api/communities/invite/${encodeURIComponent(code)}/join`).then(r=>r.data),
  mute: (id:number, muted:boolean) => api.post(`/api/communities/${id}/mute`, {muted}).then(r=>r.data),
  report: (id:number, data:{reason:string, details?:string, target_user_id?:number}) =>
    api.post(`/api/communities/${id}/report`, data).then(r=>r.data),
}

export const channelApi = {
  list: () => api.get(`/api/channels`).then(r=>r.data),
  create: (data:{name:string, description?:string, avatar_url?:string|null, icon?:string|null, cover_theme?:string|null, cover_url?:string|null, category?:string|null, avatar_theme?:string|null}) => api.post(`/api/channels`, data).then(r=>r.data),
  update: (id:number, data:{name?:string, description?:string|null, avatar_url?:string|null, icon?:string|null, cover_theme?:string|null, cover_url?:string|null, category?:string|null, avatar_theme?:string|null}) => api.patch(`/api/channels/${id}`, data).then(r=>r.data),
  remove: (id:number) => api.delete(`/api/channels/${id}`).then(r=>r.data),
  follow: (id:number) => api.post(`/api/channels/${id}/follow`).then(r=>r.data),
  // Phase 17: mute is stored server-side so it syncs across devices.
  mute: (id:number, muted:boolean) => api.post(`/api/channels/${id}/mute`, { muted }).then(r=>r.data),
  unfollow: (id:number) => api.delete(`/api/channels/${id}/follow`).then(r=>r.data),
  posts: (id:number, q?:string) => api.get(`/api/channels/${id}/posts${q ? `?q=${encodeURIComponent(q)}` : ''}`).then(r=>r.data),
  editPost: (id:number, postId:number, content:string) => api.patch(`/api/channels/${id}/posts/${postId}`, {content}).then(r=>r.data),
  pinPost: (id:number, postId:number, pinned:boolean) => api.post(`/api/channels/${id}/posts/${postId}/pin`, {pinned}).then(r=>r.data),
  markRead: (id:number) => api.post(`/api/channels/${id}/read`, {}).then(r=>r.data),
  admins: (id:number) => api.get(`/api/channels/${id}/admins`).then(r=>r.data),
  addAdmin: (id:number, username:string) => api.post(`/api/channels/${id}/admins`, {username}).then(r=>r.data),
  removeAdmin: (id:number, userId:number) => api.delete(`/api/channels/${id}/admins/${userId}`).then(r=>r.data),
  insights: (id:number) => api.get(`/api/channels/${id}/insights`).then(r=>r.data),
  post: (id:number, content:string) => api.post(`/api/channels/${id}/posts`, {content}).then(r=>r.data),
  deletePost: (id:number, postId:number) => api.delete(`/api/channels/${id}/posts/${postId}`).then(r=>r.data),
  reactPost: (id:number, postId:number, emoji:string) => api.post(`/api/channels/${id}/posts/${postId}/reactions`, {emoji}).then(r=>r.data),
  // Phase 23.1: real forward into chosen chats/groups; count moves only then.
  forwardPost: (id:number, postId:number, conversationIds:number[]) => api.post(`/api/channels/${id}/posts/${postId}/forward`, {conversation_ids: conversationIds}).then(r=>r.data),
  polls: (id:number) => api.get(`/api/channels/${id}/polls`).then(r=>r.data),
  createPoll: (id:number, data:{question:string, options:string[]}) => api.post(`/api/channels/${id}/polls`, data).then(r=>r.data),
  votePoll: (id:number, pollId:number, optionIds:number[]) => api.post(`/api/channels/${id}/polls/${pollId}/vote`, {option_ids: optionIds}).then(r=>r.data),
  closePoll: (id:number, pollId:number) => api.post(`/api/channels/${id}/polls/${pollId}/close`, {}).then(r=>r.data),
  deletePoll: (id:number, pollId:number) => api.delete(`/api/channels/${id}/polls/${pollId}`).then(r=>r.data),
}

export const liveLocationApi = {
  start: (data:{conversation_id:number, lat:number, lon:number, accuracy?:number|null, duration_minutes:number}) => api.post('/api/live-location/start', data).then(r=>r.data),
  update: (id:number, data:{lat:number, lon:number, accuracy?:number|null}) => api.post(`/api/live-location/${id}/update`, data).then(r=>r.data),
  stop: (id:number) => api.post(`/api/live-location/${id}/stop`).then(r=>r.data),
  get: (id:number) => api.get(`/api/live-location/${id}`).then(r=>r.data),
  byConversation: (convId:number, signal?:AbortSignal) => api.get(`/api/live-location/by-conversation/${convId}`, { signal }).then(r=>r.data),
}

export const groupCallsApi = {
  start: (data:{conversation_id:number, call_type:'voice'|'video'}) => api.post('/api/group-calls/start', data).then(r=>r.data),
  end: (id:number) => api.post(`/api/group-calls/${id}/end`).then(r=>r.data),
  active: (convId:number, signal?:AbortSignal) => api.get(`/api/group-calls/active?conversation_id=${convId}`, { signal }).then(r=>r.data),
  invite: (id:number, userId:number) => api.post(`/api/group-calls/${id}/invite`, { user_id: userId }).then(r=>r.data),
}

export const msgApi = {
  list: (cid:number, params:any={}, signal?:AbortSignal) => {
    const q = new URLSearchParams()
    if (params.before) q.set('before', params.before)
    if (params.limit) q.set('limit', params.limit)
    if (params.search) q.set('search', params.search)
    return api.get(`/api/conversations/${cid}/messages?${q.toString()}`, { signal }).then(r=>r.data)
  },
  // Phase 45: 20s cap (vs 60s global) — a half-dead connection fails
  // fast into the bounded retry queue; client_id idempotency makes the
  // retry duplicate-safe even if the first attempt landed server-side.
  send: (cid:number, data:any) => api.post(`/api/conversations/${cid}/messages`, data, { timeout: 20000 }).then(r=>r.data),
  viewOnce: (mid:number) => api.post(`/api/messages/${mid}/view-once`).then(r=>r.data),
  edit: (mid:number, content:string) => api.patch(`/api/messages/${mid}`, { content }).then(r=>r.data),
  delete: (mid:number) => api.delete(`/api/messages/${mid}`).then(r=>r.data),
  delivered: (mid:number) => api.post(`/api/messages/${mid}/delivered`).then(r=>r.data),
  markRead: (mid:number) => api.post(`/api/messages/${mid}/read`).then(r=>r.data),
  react: (mid:number, emoji:string) => api.post(`/api/messages/${mid}/reactions`, { emoji }).then(r=>r.data),
  removeReaction: (mid:number, emoji:string) => api.delete(`/api/messages/${mid}/reactions?emoji=${encodeURIComponent(emoji)}`).then(r=>r.data),
  receipts: (mid:number) => api.get(`/api/messages/${mid}/receipts`).then(r=>r.data),
  search: (q:string, cid?:number, signal?:AbortSignal) => api.get(`/api/messages/search?q=${encodeURIComponent(q)}${cid?`&conversation_id=${cid}`:''}`, { signal }).then(r=>r.data),
}

export const uploadApi = {
  // Phase 26.1: media_upload_quality=standard downscales photos on the
  // device first (utils/mediaQuality); original/GIF/video/files and any
  // compression failure send the untouched file. Avatar is separate
  // below and never compressed here.
  upload: async (file:File, onProgress?:(p:number)=>void, signal?:AbortSignal) => {
    const toSend = await maybeCompressForUpload(file)
    const fd = new FormData()
    fd.append('file', toSend)
    return api.post('/api/uploads', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      signal,
      onUploadProgress: (e) => {
        if (onProgress && e.total) onProgress(Math.round((e.loaded * 100) / e.total))
      }
    }).then(r=>r.data)
  },
  avatar: (file:File) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post('/api/uploads/avatar', fd, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r=>r.data)
  }
}

export const savedApi = {
  list: (signal?:AbortSignal) => api.get('/api/saved-messages', { signal }).then(r=>r.data),
  save: (mid:number) => api.post(`/api/saved-messages/${mid}`).then(r=>r.data),
  unsave: (mid:number) => api.delete(`/api/saved-messages/${mid}`).then(r=>r.data),
}

export const moderationApi = {
  report: (target_type:string, target_id:number, reason:string, details?:string) =>
    api.post('/api/moderation/reports', { target_type, target_id, reason, details }).then(r=>r.data),
  reports: (status='open') => api.get('/api/moderation/reports', { params: { status } }).then(r=>r.data),
  resolve: (id:number, action:string) => api.post(`/api/moderation/reports/${id}/resolve`, { action }).then(r=>r.data),
  analyze: (id:number) => api.post(`/api/moderation/reports/${id}/analyze`).then(r=>r.data),
  users: (search='') => api.get('/api/moderation/users', { params: { search } }).then(r=>r.data),
  deactivate: (id:number) => api.post(`/api/moderation/users/${id}/deactivate`).then(r=>r.data),
  reactivate: (id:number) => api.post(`/api/moderation/users/${id}/reactivate`).then(r=>r.data),
  deleteUser: (id:number) => api.post(`/api/moderation/users/${id}/delete`).then(r=>r.data),
  eraseUser: (id:number) => api.post(`/api/moderation/users/${id}/erase`).then(r=>r.data),
  setAdmin: (id:number, is_admin:boolean) => api.post(`/api/moderation/users/${id}/set-admin`, { is_admin }).then(r=>r.data),
  audit: (limit=50) => api.get('/api/moderation/audit', { params: { limit } }).then(r=>r.data),
  bans: () => api.get('/api/moderation/bans').then(r=>r.data),
  ban: (email:string, reason?:string) => api.post('/api/moderation/bans', { email, reason }).then(r=>r.data),
  banUser: (user_id:number, reason?:string) => api.post('/api/moderation/bans', { user_id, reason }).then(r=>r.data),
  unban: (id:number) => api.delete(`/api/moderation/bans/${id}`).then(r=>r.data),
  appeal: (email:string, message:string) => api.post('/api/moderation/appeals', { email, message }).then(r=>r.data),
  appealInfo: () => api.get('/api/moderation/appeal-info').then(r=>r.data),
  stats: () => api.get('/api/moderation/stats').then(r=>r.data),
}

export const callsApi = {
  history: () => api.get('/api/calls/history').then(r=>r.data),
  start: (data:any) => api.post('/api/calls/start', data).then(r=>r.data),
  end: (id:number, status?:string) => api.post(`/api/calls/${id}/end`, {status}).then(r=>r.data),
  accept: (id:number) => api.post(`/api/calls/${id}/accept`).then(r=>r.data),
  reject: (id:number) => api.post(`/api/calls/${id}/reject`).then(r=>r.data),
  turn: () => api.get('/api/calls/turn').then(r=>r.data),
  createLink: (data:{call_type:'voice'|'video', expires_in_hours:number|null}) => api.post('/api/calls/links', data).then(r=>r.data),
  listLinks: () => api.get('/api/calls/links').then(r=>r.data),
  revokeLink: (id:number) => api.delete(`/api/calls/links/${id}`).then(r=>r.data),
  previewLink: (token:string) => api.get(`/api/calls/links/${encodeURIComponent(token)}`).then(r=>r.data),
  joinLink: (token:string) => api.post(`/api/calls/links/${encodeURIComponent(token)}/join`).then(r=>r.data),
}

export const settingsApi = {
  get: () => api.get('/api/settings').then(r=>r.data),
  update: (data:any) => api.patch('/api/settings', data).then(r=>r.data),
  sessions: () => api.get('/api/settings/sessions').then(r=>r.data),
}

export const extendedApi = {
  forward: (mid:number, cids:number[]) => api.post(`/api/messages/${mid}/forward`, { conversation_ids: cids }).then(r=>r.data),
  clear: (cid:number) => api.post(`/api/conversations/${cid}/clear`).then(r=>r.data),
  exportChat: (cid:number, format:'json'|'txt'='json') => {
    if (format==='txt') return api.get(`/api/conversations/${cid}/export?format=txt`, { responseType: 'blob' }).then(r=>r.data)
    return api.get(`/api/conversations/${cid}/export?format=json`).then(r=>r.data)
  },
  // Phase 28: optional timed mute; backend durations '1h'|'8h'|'24h'|'7d',
  // omitted duration with muted=true means mute until manually unmuted.
  mute: (cid:number, muted:boolean, duration?:'1h'|'8h'|'24h'|'7d') =>
    api.post(`/api/conversations/${cid}/mute`, { muted, ...(muted && duration ? { duration } : {}) }).then(r=>r.data),
  contacts: () => api.get('/api/contacts').then(r=>r.data),
  markNotificationsRead: () => api.post('/api/notifications/mark-read').then(r=>r.data),
  changePassword: (current:string, next:string) => api.patch('/api/users/me/password', { current_password: current, new_password: next }).then(r=>r.data),
}

export const statusApi = {
  feed: () => api.get('/api/status/feed').then(r=>r.data),
  my: () => api.get('/api/status/my').then(r=>r.data),
  create: (data:FormData) => api.post('/api/status', data, { headers: {'Content-Type':'multipart/form-data'}}).then(r=>r.data),
  createMedia: (data:FormData) => api.post('/api/status/with-media', data, { headers: {'Content-Type':'multipart/form-data'}}).then(r=>r.data),
  del: (id:number) => api.delete(`/api/status/${id}`).then(r=>r.data),
  // Phase 17: mute a person's statuses (server-side, syncs devices).
  muteUser: (userId:number) => api.post(`/api/status/mute/${userId}`).then(r=>r.data),
  unmuteUser: (userId:number) => api.delete(`/api/status/mute/${userId}`).then(r=>r.data),
  view: (id:number) => api.post(`/api/status/${id}/view`).then(r=>r.data),
  viewers: (id:number) => api.get(`/api/status/${id}/viewers`).then(r=>r.data),
  // Phase 25: real reactions, quoted reply, Close Friends, archive.
  react: (id:number, emoji:string) => api.post(`/api/status/${id}/react`, { emoji }).then(r=>r.data),
  reply: (id:number, content:string) => api.post(`/api/status/${id}/reply`, { content }).then(r=>r.data),
  closeFriends: () => api.get('/api/status/close-friends').then(r=>r.data),
  saveCloseFriends: (friendIds:number[]) => api.put('/api/status/close-friends', { friend_ids: friendIds }).then(r=>r.data),
  archive: () => api.get('/api/status/archive').then(r=>r.data),
  // Phase 41: Morning Feather daily prompt + Paper Plane kind notes.
  featherToday: () => api.get('/api/status/feather/today').then(r=>r.data),
  postFeather: (content:string, promptId:string, privacy:string) =>
    api.post('/api/status/feather', { content, prompt_id: promptId, privacy }).then(r=>r.data),
  sendPlane: (recipientId:number, note:string, revealSender:boolean, prompt?:string) =>
    api.post('/api/status/paper-plane', { recipient_id: recipientId, note, reveal_sender: revealSender, prompt: prompt || undefined }).then(r=>r.data),
  planes: () => api.get('/api/status/paper-planes').then(r=>r.data),
  replyPlane: (id:number, content:string) =>
    api.post(`/api/status/paper-planes/${id}/reply`, { content }).then(r=>r.data),
  thankPlane: (id:number, emoji:string) =>
    api.post(`/api/status/paper-planes/${id}/thank`, { emoji }).then(r=>r.data),
  repost: (id:number) => api.post(`/api/status/${id}/repost`).then(r=>r.data),
  highlights: {
    list: (signal?:AbortSignal) => api.get('/api/status/highlights', { signal }).then(r=>r.data),
    create: (title:string) => api.post('/api/status/highlights', {title}).then(r=>r.data),
    addItem: (hid:number, sid:number) => api.post(`/api/status/highlights/${hid}/items`, {status_id:sid}).then(r=>r.data),
    removeItem: (hid:number, sid:number) => api.delete(`/api/status/highlights/${hid}/items/${sid}`).then(r=>r.data),
    delete: (hid:number) => api.delete(`/api/status/highlights/${hid}`).then(r=>r.data),
  },
}

export const pollApi = {
  list: (cid:number) => api.get(`/api/conversations/${cid}/polls`).then(r=>r.data),
  create: (cid:number, data:any) => api.post(`/api/conversations/${cid}/polls`, data).then(r=>r.data),
  vote: (pid:number, optionIds:number[]) => api.post(`/api/polls/${pid}/vote`, {option_ids:optionIds}).then(r=>r.data),
  delete: (pid:number) => api.delete(`/api/polls/${pid}`).then(r=>r.data),
  close: (pid:number) => api.post(`/api/polls/${pid}/close`).then(r=>r.data),
}

export const msgPinApi = {
  pin: (mid:number) => api.post(`/api/messages/${mid}/pin`).then(r=>r.data),
  unpin: (mid:number) => api.post(`/api/messages/${mid}/unpin`).then(r=>r.data),
  list: (cid:number) => api.get(`/api/conversations/${cid}/pinned`).then(r=>r.data),
}

export const linkPreviewApi = {
  fetch: (url:string) => api.post('/api/link-preview', {url}).then(r=>r.data),
}

export const profileStatusApi = {
  set: (status_message:string, expires_in?:string) => api.post('/api/users/me/status', {status_message, expires_in}).then(r=>r.data),
}

export const favoriteApi = {
  toggle: (userId:number) => api.post(`/api/contacts/${userId}/favorite`).then(r=>r.data),
  list: () => api.get('/api/contacts/favorites').then(r=>r.data),
}

export const eventApi = {
  list: (cid:number) => api.get(`/api/conversations/${cid}/events`).then(r=>r.data),
  create: (cid:number, data:any) => api.post(`/api/conversations/${cid}/events`, data).then(r=>r.data),
  respond: (eid:number, response:string) => api.post(`/api/events/${eid}/respond`, {response}).then(r=>r.data),
  delete: (eid:number) => api.delete(`/api/events/${eid}`).then(r=>r.data),
}

// One round trip for everything a chat open needs beyond history
// (polls + events + pinned). Panels keep their dedicated endpoints.
export const extrasApi = {
  get: (cid:number) => api.get(`/api/conversations/${cid}/extras`).then(r=>r.data),
}

export const scheduledApi = {
  list: (cid:number) => api.get(`/api/conversations/${cid}/scheduled`).then(r=>r.data),
  create: (cid:number, data:any) => api.post(`/api/conversations/${cid}/scheduled`, data).then(r=>r.data),
  update: (id:number, data:any) => api.patch(`/api/scheduled/${id}`, data).then(r=>r.data),
  cancel: (id:number) => api.delete(`/api/scheduled/${id}`).then(r=>r.data),
}

// Phase 27: server message reminders (fire even when the app is closed).
export const remindersApi = {
  list: () => api.get('/api/reminders').then(r=>r.data),
  create: (data:any) => api.post('/api/reminders', data).then(r=>r.data),
  cancel: (id:number) => api.delete(`/api/reminders/${id}`).then(r=>r.data),
}

export const notifSettingsApi = {
  get: () => api.get('/api/notification-settings').then(r=>r.data),
  update: (data:any) => api.post('/api/notification-settings', data).then(r=>r.data),
  delete: (id:number) => api.delete(`/api/notification-settings/${id}`).then(r=>r.data),
}

// Phase 17: sessions are the real auth sessions. Ids are opaque
// strings (not numbers); there is no client-side "mark current" —
// the server knows which session the request belongs to.
export const sessionsApi = {
  list: () => api.get('/api/auth/sessions').then(r=>r.data),
  remove: (id:string|number) =>
    api.delete(`/api/auth/sessions/${encodeURIComponent(String(id))}`).then(r=>r.data),
  logoutOthers: async () => {
    // Phase 48: success===false envelopes now reject; keep this
    // helper's envelope contract for its caller instead of throwing.
    let r: any
    try {
      r = await sessionsApi.list()
    } catch (e: any) {
      return { success: false, message: e?.message || 'Other sessions could not be logged out' }
    }
    if (r && r.success === false) return r
    const others = (Array.isArray(r?.data) ? r.data : []).filter((x: any) => !x?.is_current)
    let removed = 0
    let failed = 0
    for (const other of others) {
      try {
        const res: any = await sessionsApi.remove(other.id)
        if (res && res.success === false) failed += 1
        else removed += 1
      } catch {
        failed += 1
      }
    }
    return {
      success: failed === 0,
      data: { removed, failed },
      message: failed > 0 ? 'Some other sessions could not be logged out' : undefined,
    }
  },
}

export const stickerApi = {
  packs: () => api.get('/api/sticker-packs').then(r=>r.data),
  recent: () => api.get('/api/stickers/recent').then(r=>r.data),
  use: (id:number) => api.post(`/api/stickers/${id}/use`).then(r=>r.data),
  toggleFavorite: (id:number) => api.post(`/api/stickers/${id}/favorite`).then(r=>r.data),
  createPack: (name:string) => api.post('/api/sticker-packs', { name }).then(r=>r.data),
  addSticker: (packId:number, data:{image_url:string, emoji?:string}) => api.post(`/api/sticker-packs/${packId}/stickers`, data).then(r=>r.data),
  deletePack: (packId:number) => api.delete(`/api/sticker-packs/${packId}`).then(r=>r.data),
}

export const insightsApi = {
  chat: (cid:number) => api.get(`/api/conversations/${cid}/insights`).then(r=>r.data),
}

export const storageApi = {
  dashboard: () => api.get('/api/storage').then(r=>r.data),
}

export const privacyApi = {
  get: () => api.get('/api/privacy').then(r=>r.data),
  update: (data:any) => api.patch('/api/privacy', data).then(r=>r.data),
}

export const securityApi = {
  alerts: () => api.get('/api/security/alerts').then(r=>r.data),
  markSeen: () => api.post('/api/security/alerts/seen').then(r=>r.data),
}

export const passkeyApi = {
  list: () => api.get('/api/passkeys').then(r=>r.data),
  registerOptions: () => api.post('/api/passkeys/register/options', {}).then(r=>r.data),
  registerVerify: (data:{challenge_id:string, credential:any, label?:string}) => api.post('/api/passkeys/register/verify', data).then(r=>r.data),
  remove: (id:number) => api.delete(`/api/passkeys/${id}`).then(r=>r.data),
  loginOptions: (identifier?:string) => api.post('/api/passkeys/login/options', identifier ? {identifier} : {}).then(r=>r.data),
  loginVerify: (data:{identifier?:string, challenge_id:string, credential:any}) => api.post('/api/passkeys/login/verify', data).then(r=>r.data),
}

export const memoriesApi = {
  list: (limit=20, signal?:AbortSignal) => api.get(`/api/memories?limit=${limit}`, { signal }).then(r=>r.data),
}

export const feedbackApi = {
  send: (data:{category:string, message:string, app_version?:string, image_url?:string}) => api.post('/api/feedback', data).then(r=>r.data),
  list: (status='new') => api.get('/api/feedback', { params: { status } }).then(r=>r.data),
  markReviewed: (id:number, reviewed=true) => api.post(`/api/feedback/${id}/reviewed`, { reviewed }).then(r=>r.data),
}

export const predictionsApi = {
  create: (data:{conversation_id:number, question:string, options:string[], closes_at?:string|null}) => api.post('/api/predictions', data).then(r=>r.data),
  list: (cid:number) => api.get(`/api/predictions/by-conversation/${cid}`).then(r=>r.data),
  vote: (id:number, option_index:number) => api.post(`/api/predictions/${id}/vote`, { option_index }).then(r=>r.data),
  resolve: (id:number, result_index:number) => api.post(`/api/predictions/${id}/resolve`, { result_index }).then(r=>r.data),
  standings: (cid:number) => api.get(`/api/predictions/by-conversation/${cid}/standings`).then(r=>r.data),
}

export const recentlyContactedApi = {
  list: () => api.get('/api/recently-contacted').then(r=>r.data),
}

/** In-app AI model picker selection (local-only). Null = server default. */
export function getAiSelection(): { provider?: string; model?: string } {
  try {
    const raw = localStorage.getItem('kb_ai_model')
    if (!raw) return {}
    const o = JSON.parse(raw)
    const out: { provider?: string; model?: string } = {}
    if (typeof o?.provider === 'string' && o.provider) out.provider = o.provider
    if (typeof o?.model === 'string' && o.model) out.model = o.model
    return out
  } catch {
    return {}
  }
}

export const aiApi = {
  describeImage: (messageId: number, question?: string, attachmentId?: number) =>
    api.post('/api/ai/describe-image', { message_id: messageId, ...(attachmentId ? { attachment_id: attachmentId } : {}), ...(question ? { question } : {}) }).then(r => r.data),
  editImage: (messageId: number, payload: { mode: string; prompt?: string; preset?: string; seed?: number }, attachmentId?: number) =>
    api.post('/api/ai/edit-image', { message_id: messageId, ...(attachmentId ? { attachment_id: attachmentId } : {}), ...payload }).then(r => r.data),
  chat: (message: string, history?: {role:string;content:string}[]) =>
    api.post('/api/ai/chat', { message, history, ...getAiSelection() }).then(r=>r.data),
  // Token-streaming chat: resolves with the full reply, calling onToken as
  // each delta arrives so the UI renders word-by-word.
  chatStream: async (
    message: string,
    history: {role:string;content:string}[] | undefined,
    onToken: (t: string) => void,
    signal?: AbortSignal,
  ): Promise<string> => {
    const base = isNativeApp() ? PROD_ORIGIN : ''
    const token = getAccessToken()
    const res = await fetch(`${base}/api/ai/chat/stream`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message, history }),
    })
    if (!res.ok || !res.body) throw new Error('Stream failed')
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let full = ''
    let final: string | null = null
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) {
        if (!line.startsWith('data: ')) continue
        const data = line.slice(6)
        if (data === '[DONE]') continue
        try {
          const ev = JSON.parse(data)
          if (ev.type === 'token' && ev.content) {
            full += ev.content
            onToken(ev.content)
          } else if (ev.type === 'final' && typeof ev.content === 'string') {
            final = ev.content
          }
        } catch { /* partial line; next chunk completes it */ }
      }
    }
    return final ?? full
  },
  action: (code: string, language: string, action: string, instruction?: string) =>
    api.post('/api/ai/action', { code, language, action, instruction }).then(r=>r.data),
  summarize: (text: string) =>
    api.post('/api/ai/summarize', { message: text, ...getAiSelection() }).then(r=>r.data),
  translate: (text: string, targetLanguage?: string) =>
    api.post('/api/ai/translate', { message: text, target_language: targetLanguage || 'English', ...getAiSelection() }).then(r=>r.data),
  providers: () =>
    api.get('/api/ai/providers').then(r=>r.data),
  getLanguages: () =>
    api.get('/api/ai/languages').then(r=>r.data),
  status: () =>
    api.get('/api/ai/status').then(r=>r.data),
  generateImage: (prompt: string, model?: string, size?: { width: number; height: number }) =>
    api.post('/api/ai/image', { prompt, ...(model ? { model } : {}), ...(size ?? {}) }).then(r=>r.data),
  imageModels: () =>
    api.get('/api/ai/image/models').then(r=>r.data),
  analyzeFile: (file: File, question?: string) => {
    const fd = new FormData()
    fd.append('file', file)
    if (question) fd.append('question', question)
    return api.post('/api/ai/analyze', fd, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r=>r.data)
  },
  transcribe: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return api.post('/api/ai/transcribe', fd, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r=>r.data)
  },
  smartSearch: (query: string, signal?: AbortSignal) =>
    api.post('/api/ai/smart-search', { message: query }, { signal }).then(r=>r.data),
}

export const blockApi = {
  block: (userId: number) => api.post(`/api/contacts/${userId}/block`).then(r=>r.data),
  unblock: (userId: number) => api.post(`/api/contacts/${userId}/unblock`).then(r=>r.data),
  list: () => api.get('/api/contacts/blocked').then(r=>r.data),
}

export const backupApi = {
  export: () => api.get('/api/backup/export').then(r=>r.data),
  restore: (backup: any) => api.post('/api/backup/restore', backup).then(r=>r.data),
}

export const passportApi = {
  journey: (mid:number) => api.get(`/api/messages/${mid}/passport`).then(r=>r.data),
}

export const pushApi = {
  register: (data: { token: string; platform?: string; device_id?: string }) =>
    api.post('/api/push/tokens', data).then(r=>r.data),
  unregister: (data: { token: string }) =>
    api.post('/api/push/tokens/unregister', data).then(r=>r.data),
  status: () => api.get('/api/push/status').then(r=>r.data),
}

export type AgentChatMode = 'normal' | 'regenerate' | 'edit'

/** Phase 39 Kron Agent actions ("do anything"): plan → confirm → execute → undo. */
export interface AgentPlannedAction {
  type: string
  title?: string
  summary?: string
  params?: Record<string, any>
  requires_confirmation?: boolean
  destructive?: boolean
}
export interface AgentActionPlan {
  kind: 'action' | 'answer' | 'clarify' | 'chat'
  action?: AgentPlannedAction
  answer?: string
  candidates?: { label: string; params?: Record<string, any> }[]
}
export interface AgentActionResult {
  ok: boolean
  message?: string
  link?: { conversation_id?: number; channel_id?: number; label?: string } | null
  undo?: { type: string; params?: Record<string, any>; label?: string } | null
  log_id?: number | string
}

export const agentApi = {
  chat: (message: string, conversationId?: number | null, mode: AgentChatMode = 'normal') =>
    api.post('/api/ai/agent/chat', { message, conversation_id: conversationId ?? null, mode, ...getAiSelection() }).then(r=>r.data),
  conversations: () =>
    api.get('/api/ai/agent/conversations').then(r=>r.data),
  history: (conversationId: number) =>
    api.get(`/api/ai/agent/conversations/${conversationId}/messages`).then(r=>r.data),
  removeConversation: (conversationId: number) =>
    api.delete(`/api/ai/agent/conversations/${conversationId}`).then(r=>r.data),
  patchConversation: (conversationId: number, patch: { title?: string; pinned?: boolean }) =>
    api.patch(`/api/ai/agent/conversations/${conversationId}`, patch).then(r=>r.data),
  retrieve: (query: string, k: number = 10, signal?: AbortSignal) =>
    api.post('/api/ai/agent/retrieve', { query, k }, { signal }).then(r=>r.data),
  // Shared-brain streaming chat: SSE `conversation`, then real `token`
  // deltas from live providers (help guide arrives as one token), then
  // `final` with the complete text. Resolves with the full reply; an
  // `error` event after partial output resolves with the partial text
  // and flags it via onError so the UI can label it honestly.
  chatStream: async (
    message: string,
    conversationId: number | null | undefined,
    handlers: {
      onConversation?: (id: number, provider?: string) => void,
      onToken?: (delta: string) => void,
      onFinal?: (text: string) => void,
      onError?: (partial: string) => void,
      mode?: AgentChatMode,
    },
    signal?: AbortSignal,
  ): Promise<string> => {
    const base = isNativeApp() ? PROD_ORIGIN : ''
    const token = getAccessToken()
    const res = await fetch(`${base}/api/ai/agent/chat/stream`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message, conversation_id: conversationId ?? null, mode: handlers.mode ?? 'normal', ...getAiSelection() }),
    })
    if (!res.ok || !res.body) {
      const err: any = new Error(res.status === 429 ? 'Too many requests right now — wait a moment and try again.' : 'Stream failed')
      err.response = { status: res.status }
      throw err
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let full = ''
    const parseLine = (line: string) => {
      if (!line.startsWith('data: ')) return
      const data = line.slice(6)
      if (data === '[DONE]') return
      try {
        const ev = JSON.parse(data)
        if (ev.type === 'conversation' && typeof ev.conversation_id === 'number') {
          handlers.onConversation?.(ev.conversation_id, ev.provider)
        } else if (ev.type === 'token' && typeof ev.content === 'string') {
          full += ev.content
          handlers.onToken?.(ev.content)
        } else if (ev.type === 'final' && typeof ev.content === 'string') {
          full = ev.content
          handlers.onFinal?.(ev.content)
        } else if (ev.type === 'error' && typeof ev.content === 'string') {
          // Partial output is kept and labelled; a bare error with no
          // partial text surfaces as the reply only when nothing streamed.
          if (ev.partial || full) {
            full = ev.content || full
            handlers.onError?.(full)
            handlers.onFinal?.(full)
          } else {
            full = ev.content
            handlers.onFinal?.(ev.content)
          }
        }
      } catch { /* partial line; next chunk completes it */ }
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''
      for (const line of lines) parseLine(line)
    }
    // A final event split across the last chunks has no trailing newline.
    if (buffer.trim()) parseLine(buffer)
    return full
  },
  index: (incremental: boolean = false, files?: string[]) =>
    api.post('/api/ai/agent/index', { incremental, files }).then(r=>r.data),
  indexStatus: () =>
    api.get('/api/ai/agent/index/status').then(r=>r.data),
  listTools: () =>
    api.get('/api/ai/agent/tools').then(r=>r.data),
  // Phase 39 actions. plan never executes; execute is only called after
  // the user confirms when the plan says requires_confirmation.
  planAction: (text: string, currentConversationId?: number | null, params?: Record<string, any>, signal?: AbortSignal) =>
    api.post('/api/ai/agent/actions/plan', {
      text,
      ...(currentConversationId != null ? { current_conversation_id: currentConversationId } : {}),
      ...(params && Object.keys(params).length ? { params } : {}),
    }, { signal }).then(r=>r.data),
  executeAction: (action: { type: string; params?: Record<string, any> }) =>
    api.post('/api/ai/agent/actions/execute', { action }).then(r=>r.data),
  undoAction: (undo: { type: string; params?: Record<string, any>; label?: string }) =>
    api.post('/api/ai/agent/actions/undo', { undo }).then(r=>r.data),
  actionLog: (signal?: AbortSignal) =>
    api.get('/api/ai/agent/actions/log', { signal }).then(r=>r.data),
}
