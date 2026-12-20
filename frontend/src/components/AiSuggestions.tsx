import { ArrowUpRight, BellOff, Keyboard, ListChecks, User, Users, Video } from 'lucide-react'
import { AI_SUGGESTED_PROMPTS } from '../utils/ai'

const SUGGESTION_ICONS = [Users, Video, BellOff, ListChecks, User, Keyboard]

/**
 * Suggested prompts as a calm card grid (Phase 11.2). Shared by the /ai
 * page and the in-chat assistant so both surfaces stay identical. Every
 * prompt is one the help guide / live model can actually answer.
 */
export function AiSuggestions({
  disabled,
  onSelect,
}: {
  disabled?: boolean
  onSelect: (prompt: string) => void
}) {
  return (
    <div className="ai-suggestions" role="group" aria-label="Suggested prompts">
      {AI_SUGGESTED_PROMPTS.map((q, i) => {
        const Icon = SUGGESTION_ICONS[i] ?? ArrowUpRight
        return (
          <button
            key={q}
            type="button"
            disabled={disabled}
            onClick={() => onSelect(q)}
            className="ai-suggestion phase15-row-enter"
            style={{ animationDelay: `${Math.min(i, 7) * 24}ms` }}
          >
            <span className="ai-suggestion-icon" aria-hidden>
              <Icon className="w-4 h-4" />
            </span>
            <span className="ai-suggestion-text">{q}</span>
            <ArrowUpRight className="ai-suggestion-arrow w-4 h-4" aria-hidden />
          </button>
        )
      })}
    </div>
  )
}
