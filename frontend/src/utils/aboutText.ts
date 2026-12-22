const LEGACY_DEFAULT_ABOUTS = new Set([
  "Hey there! I'm using KB Chat.",
  "Hey there! I'm using KB-CHAT.",
  "Hey there! I'm using KBChat.",
  "Hey there! I'm using Kryzen.",
])

/** Display-only branding cleanup for the old default profile status. */
export function displayAbout(about?: string | null): string {
  if (!about) return ''
  return LEGACY_DEFAULT_ABOUTS.has(about.trim())
    ? "Hey there! I'm using Kronizen."
    : about
}
