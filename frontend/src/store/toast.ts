import { create } from 'zustand'

export type ToastAction = { label: string; run: () => void }
type Toast = { id: number; message: string; type: 'success' | 'error' | 'info'; action?: ToastAction }

interface ToastState {
  toasts: Toast[]
  push: (message: string, type?: Toast['type'], action?: ToastAction) => void
  remove: (id: number) => void
}

let nextId = 1

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (message, type = 'info', action) => {
    const id = nextId++
    set((s) => ({ toasts: [...s.toasts, { id, message, type, action }] }))
    // Action toasts (Undo) stay longer so they are actually reachable.
    setTimeout(
      () => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
      action ? 6000 : 3000,
    )
  },
  remove: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}))
