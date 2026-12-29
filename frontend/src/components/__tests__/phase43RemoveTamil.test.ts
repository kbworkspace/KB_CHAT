import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { navAriaLabel, navLabel } from '../../utils/i18n'
import { normalizeAppLanguage } from '../../store/settings'
import { readVoiceLang, VOICE_LANGS, VOICE_LANG_KEY } from '../../utils/voiceInput'
import { AGENT_SUGGESTION_CHIPS } from '../AgentPanel'

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/
const TANGLISH = /\b(pannu|anuppu|indha|inniki|innaikku|vanakkam|semma|sandai|kovam)\b/i

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      return name === '__tests__' ? [] : sourceFiles(path)
    }
    return /\.(ts|tsx|css)$/.test(name) ? [path] : []
  })
}

describe('Phase 43 remove Tamil words', () => {
  it('no Tamil script or Tanglish in frontend source (tests excluded)', () => {
    const offenders: string[] = []
    for (const file of sourceFiles('src')) {
      const text = readFileSync(file, 'utf8')
      if (TAMIL_SCRIPT.test(text) || TANGLISH.test(text)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('agent chips are English; Hindi voice option remains', () => {
    expect(AGENT_SUGGESTION_CHIPS.join(' ')).not.toMatch(TANGLISH)
    expect(VOICE_LANGS.map((l) => l.code)).toEqual(['en-IN', 'hi-IN'])
    expect(VOICE_LANGS.map((l) => l.label)).toEqual(['English', 'Hindi'])
  })

  it('stored legacy settings migrate to English without breaking', () => {
    expect(normalizeAppLanguage('ta')).toBe('en')
    expect(normalizeAppLanguage('en')).toBe('en')
    expect(normalizeAppLanguage(undefined)).toBe('en')
    expect(navLabel('chats', 'ta')).toBe('Chats')
    expect(navAriaLabel('status', null, 'ta')).toBe('Status')
    localStorage.setItem(VOICE_LANG_KEY, 'ta-IN')
    expect(readVoiceLang()).toBe('en-IN')
    expect(localStorage.getItem(VOICE_LANG_KEY)).toBe('en-IN')
    localStorage.setItem(VOICE_LANG_KEY, 'hi-IN')
    expect(readVoiceLang()).toBe('hi-IN')
  })
})
