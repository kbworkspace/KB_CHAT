import { create } from 'zustand'

/**
 * Phase 28: one global "view this person's profile" surface.
 * Any entry point (chat header, group/community/channel member rows,
 * global search, contacts) calls openProfile(username); ChatPanels
 * renders the UserProfilePanel sheet above whatever panel is open.
 * Closing returns focus to the element that opened it (best effort).
 */
interface ProfileViewState {
  username: string | null
  openProfile: (username: string) => void
  closeProfile: () => void
}

let returnFocusTo: HTMLElement | null = null

export const useProfileViewStore = create<ProfileViewState>((set, get) => ({
  username: null,
  openProfile: (username) => {
    const name = (username || '').trim().replace(/^@+/, '')
    if (!name) return
    // Only capture the trigger on the first open; switching profiles
    // from inside the sheet should still return to the original row.
    if (!get().username && typeof document !== 'undefined') {
      const el = document.activeElement
      returnFocusTo = el instanceof HTMLElement ? el : null
    }
    set({ username: name })
  },
  closeProfile: () => {
    if (!get().username) return
    set({ username: null })
    const el = returnFocusTo
    returnFocusTo = null
    if (el && typeof document !== 'undefined' && document.contains(el)) {
      try { el.focus() } catch {}
    }
  },
}))
