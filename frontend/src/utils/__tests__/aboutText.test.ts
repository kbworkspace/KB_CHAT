import { describe, expect, it } from 'vitest'
import { displayAbout } from '../aboutText'

describe('displayAbout', () => {
  it('updates only the legacy default status branding', () => {
    expect(displayAbout("Hey there! I'm using KB Chat.")).toBe("Hey there! I'm using Kryzen.")
    expect(displayAbout("Hey there! I'm using KB-CHAT.")).toBe("Hey there! I'm using Kryzen.")
  })

  it('leaves custom profile text unchanged', () => {
    expect(displayAbout('Building Kryzen in public')).toBe('Building Kryzen in public')
    expect(displayAbout('')).toBe('')
    expect(displayAbout(null)).toBe('')
  })
})
