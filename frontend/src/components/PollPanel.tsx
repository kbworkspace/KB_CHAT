import { useState, useEffect, useRef } from 'react'
import { pollApi, aiApi, uploadApi } from '../services/api'
import { useAuthStore } from '../store/auth'
import { useToastStore } from '../store/toast'
import { ConfirmDialog } from './ConfirmDialog'
import {
  BarChart3, Plus, X, Check, Sparkles, Dices, Image as ImageIcon,
  Loader2, ChevronUp, ChevronDown, RefreshCw, Share2, Trash2, EyeOff,
} from 'lucide-react'
import { randomDilemma, dilemmaToPoll } from '../utils/wouldYouRather'

interface PollOption {
  id: number
  text: string
  position: number
  vote_count: number
  voter_ids: number[]
  image_url?: string | null
}

interface Poll {
  id: number
  question: string
  is_multiple_choice: boolean
  closes_at: string | null
  correct_option_id: number | null
  cover_image_url?: string | null
  is_anonymous?: boolean
  total_votes: number
  options: PollOption[]
  creator_id: number | null
  creator_name: string
}

export interface DraftOption {
  text: string
  image: string | null
}

const IMAGE_URL_RE = /(https?:\/\/[^\s)]+)/gi
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp|avif)(\?|#|$)/i

/** Split a legacy option into an optional photo URL + caption text.
 * Pre-27.1 photo polls embedded the URL in the option text; new polls use
 * the proper `image_url` column, but old polls must keep rendering. */
export function splitOptionMedia(text: unknown): { img: string | null; text: string } {
  if (typeof text !== 'string' || !text) return { img: null, text: '' }
  const m = text.match(IMAGE_URL_RE) || []
  const img = m.find((u) => /\/image\/upload\//i.test(u) || IMAGE_EXT_RE.test(u)) || null
  const rest = img ? text.split(img).join(' ').replace(/\s+/g, ' ').trim() : text.trim()
  return { img, text: rest }
}

/** True when this vote hit the quiz answer (no quiz = always celebrate). */
export function quizHit(pollData: any, optionIds: number[]): boolean {
  const correct = pollData?.correct_option_id
  if (correct == null) return true
  return optionIds.includes(correct)
}

export interface PollSuggestion {
  question?: string
  options: string[]
}

/**
 * Parse an AI poll suggestion: the model is asked for raw JSON, but free
 * text may surround it — extract the first {...} block and validate strictly.
 * Returns null when unusable (caller shows an honest error, never fake data).
 */
export function parsePollSuggestion(text: unknown): PollSuggestion | null {
  if (typeof text !== 'string') return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let obj: any
  try {
    obj = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const options = Array.isArray(obj.options)
    ? obj.options.filter((o: any) => typeof o === 'string' && o.trim()).slice(0, 10)
    : []
  if (options.length < 2) return null
  const out: PollSuggestion = { options }
  if (typeof obj.question === 'string' && obj.question.trim()) {
    out.question = obj.question.trim().slice(0, 200)
  }
  return out
}

/** Prompt for an AI poll image: option subject first, question as context,
 * no text in the picture (AI lettering garbles). Capped for the API. */
export function buildPollImagePrompt(question: string, optionText: string): string {
  const subject = optionText.trim()
  const context = question.trim()
  const base = subject
    ? `${subject}${context ? `, for a poll asking "${context}"` : ''}`
    : context
  return `${base}. Bright, friendly illustration, single clear subject, no text, no words, no letters`.slice(0, 500)
}

/** Why Create is disabled, in plain words. Null = ready to create. */
export function pollValidationHint(question: string, options: DraftOption[]): string | null {
  if (!question.trim()) return 'Add a question to create the poll.'
  const filled = options.filter((o) => o.text.trim() || o.image)
  if (filled.length < 2) return 'Add at least 2 options.'
  const seen = new Set<string>()
  for (const o of filled) {
    const key = o.text.trim().toLowerCase()
    if (!key) continue
    if (seen.has(key)) return 'Two options say the same thing — make each one different.'
    seen.add(key)
  }
  return null
}

/** data:image/...;base64,... -> File, so a keyed-model result can go
 * through the normal media upload instead of being stored inline. */
export function dataUriToFile(uri: string, name = 'poll-image.jpg'): File | null {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(uri)
  if (!m) return null
  try {
    const bytes = atob(m[2])
    const arr = new Uint8Array(bytes.length)
    for (let i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i)
    const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg'
    return new File([arr], name.replace(/\.\w+$/, `.${ext}`), { type: m[1] })
  } catch {
    return null
  }
}

const DURATIONS: { id: string; label: string; ms: number | null }[] = [
  { id: 'none', label: 'No deadline', ms: null },
  { id: '1h', label: '1 hour', ms: 3_600_000 },
  { id: '1d', label: '1 day', ms: 86_400_000 },
  { id: '3d', label: '3 days', ms: 3 * 86_400_000 },
  { id: '7d', label: '7 days', ms: 7 * 86_400_000 },
]

const emptyOption = (): DraftOption => ({ text: '', image: null })

export function PollPanel({ conversationId, onClose }: { conversationId: number, onClose: () => void }) {
  const { user } = useAuthStore()
  const [polls, setPolls] = useState<Poll[]>([])
  const [showCreate, setShowCreate] = useState(false)
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState<DraftOption[]>([emptyOption(), emptyOption()])
  const [cover, setCover] = useState<string | null>(null)
  const [isMultiple, setIsMultiple] = useState(false)
  const [isAnonymous, setIsAnonymous] = useState(false)
  const [duration, setDuration] = useState('none')
  const [isQuiz, setIsQuiz] = useState(false)
  const [correctPos, setCorrectPos] = useState(0)
  const [loading, setLoading] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestError, setSuggestError] = useState<string | null>(null)
  // Ref guard: two taps in one render batch must not double-fire.
  const suggestingRef = useRef(false)
  const generatingRef = useRef(false)
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null)
  const [generatingIdx, setGeneratingIdx] = useState<number | 'cover' | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [closeTarget, setCloseTarget] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null)
  const toast = useToastStore((s) => s.push)
  const photoRef = useRef<HTMLInputElement | null>(null)
  const photoTarget = useRef(0)

  useEffect(() => { loadPolls() }, [conversationId])

  const loadPolls = async () => {
    setLoadError(false)
    try {
      const res = await pollApi.list(conversationId)
      if (res.success) setPolls(res.data || [])
      else setLoadError(true)
    } catch {
      setLoadError(true)
    }
  }

  const hint = pollValidationHint(question, options)
  const busy = loading || uploadingIdx != null || generatingIdx != null

  const handleCreate = async () => {
    if (hint || busy) return
    const filled = options.filter((o) => o.text.trim() || o.image)
    setLoading(true)
    try {
      const dur = DURATIONS.find((d) => d.id === duration)
      const res = await pollApi.create(conversationId, {
        question: question.trim(),
        options: filled.map((o) => ({ text: o.text.trim(), image_url: o.image })),
        is_multiple_choice: isMultiple,
        is_anonymous: isAnonymous,
        ...(cover ? { cover_image_url: cover } : {}),
        ...(dur?.ms ? { closes_at: new Date(Date.now() + dur.ms).toISOString() } : {}),
        ...(isQuiz ? { correct_position: Math.min(correctPos, filled.length - 1) } : {}),
      })
      if (res.success) {
        setPolls(prev => [res.data, ...prev.filter((p) => p.id !== res.data.id)])
        setQuestion('')
        setOptions([emptyOption(), emptyOption()])
        setCover(null)
        setIsQuiz(false)
        setIsAnonymous(false)
        setDuration('none')
        setCorrectPos(0)
        setShowCreate(false)
      } else {
        toast(res.message || 'Could not create the poll — try again.', 'error')
      }
    } catch (e: any) {
      toast(e?.response?.data?.detail || 'Could not create the poll — try again.', 'error')
    } finally { setLoading(false) }
  }

  const handleSuggest = async () => {
    const topic = question.trim()
    if (!topic || suggestingRef.current) return
    suggestingRef.current = true
    setSuggesting(true)
    setSuggestError(null)
    try {
      const r: any = await aiApi.chat(
        `Suggest a group poll about: "${topic}". Reply with ONLY raw JSON, no other text: {"question": "a short poll question", "options": ["3 to 5 short distinct options"]}`,
      )
      const reply = String(r?.data?.reply ?? r?.reply ?? '')
      const parsed = parsePollSuggestion(reply)
      if (!parsed) {
        setSuggestError('AI could not suggest options — try rephrasing the topic.')
        return
      }
      if (parsed.question) setQuestion(parsed.question)
      setOptions(parsed.options.map((text) => ({ text, image: null })))
      setCorrectPos(0)
    } catch {
      setSuggestError('Suggestion failed — check connection and retry.')
    } finally {
      suggestingRef.current = false
      setSuggesting(false)
    }
  }

  const handleSurprise = () => {
    const draft = dilemmaToPoll(randomDilemma())
    setQuestion(draft.question)
    setOptions(draft.options.map((text) => ({ text, image: null })))
    setCorrectPos(0)
    setSuggestError(null)
  }

  const setOption = (i: number, patch: Partial<DraftOption>) =>
    setOptions((prev) => prev.map((o, j) => (j === i ? { ...o, ...patch } : o)))

  const moveOption = (i: number, dir: -1 | 1) =>
    setOptions((prev) => {
      const j = i + dir
      if (j < 0 || j >= prev.length) return prev
      const n = [...prev]
      ;[n[i], n[j]] = [n[j], n[i]]
      return n
    })

  const pickPhoto = (i: number) => {
    photoTarget.current = i
    photoRef.current?.click()
  }

  const uploadImageFile = async (f: File): Promise<string> => {
    const r: any = await uploadApi.upload(f)
    const url = r?.data?.cloudinary_url || r?.data?.url || r?.cloudinary_url || r?.url
    if (!url) throw new Error('no url')
    return url
  }

  const handlePhoto = async (f: File | undefined) => {
    if (!f || uploadingIdx != null) return
    const i = photoTarget.current
    if (!f.type.startsWith('image/')) {
      setPhotoError('Only image files work as option photos.')
      return
    }
    setUploadingIdx(i)
    setPhotoError(null)
    try {
      const url = await uploadImageFile(f)
      setOption(i, { image: url })
    } catch {
      setPhotoError('Photo upload failed — try again.')
    } finally {
      setUploadingIdx(null)
      if (photoRef.current) photoRef.current.value = ''
    }
  }

  /** AI image for one option (or the cover). Keyless Flux returns a hosted
   * URL voters can load; a data-URI result goes through media upload. */
  const handleGenerateImage = async (target: number | 'cover') => {
    if (generatingRef.current) return
    const subject = target === 'cover' ? '' : options[target]?.text || ''
    if (!subject.trim() && !question.trim()) {
      setPhotoError('Type the option (or a question) first, then generate its image.')
      return
    }
    generatingRef.current = true
    setGeneratingIdx(target)
    setPhotoError(null)
    try {
      const prompt = buildPollImagePrompt(question, subject)
      const size = target === 'cover' ? { width: 1024, height: 576 } : { width: 768, height: 768 }
      const r: any = await aiApi.generateImage(prompt, 'flux', size)
      let url: string | undefined = r?.data?.image_url ?? r?.image_url
      if (!r?.success || !url) throw new Error(r?.message || 'generation failed')
      if (url.startsWith('data:')) {
        const file = dataUriToFile(url)
        if (!file) throw new Error('bad image data')
        url = await uploadImageFile(file)
      }
      if (target === 'cover') setCover(url)
      else setOption(target, { image: url })
    } catch (e: any) {
      const status = e?.response?.status
      setPhotoError(
        status === 429
          ? 'AI image limit reached for now — wait a minute, or upload a photo instead.'
          : 'AI image failed — try again, or upload a photo instead.',
      )
    } finally {
      generatingRef.current = false
      setGeneratingIdx(null)
    }
  }

  const handleVote = async (pollId: number, optionIds: number[]) => {
    try {
      const res = await pollApi.vote(pollId, optionIds)
      if (res.success) {
        setPolls(prev => prev.map(p => p.id === pollId ? res.data : p))
      } else {
        toast('Vote failed — try again.', 'error')
      }
    } catch {
      toast('Vote failed — try again.', 'error')
    }
  }

  const doDelete = async () => {
    if (deleteTarget == null) return
    const pollId = deleteTarget
    setDeleteTarget(null)
    try {
      const res = await pollApi.delete(pollId)
      if (res.success) setPolls(prev => prev.filter(p => p.id !== pollId))
      else toast('Could not delete the poll — try again.', 'error')
    } catch {
      toast('Could not delete the poll — try again.', 'error')
    }
  }

  const doClose = async () => {
    if (closeTarget == null) return
    const pollId = closeTarget
    setCloseTarget(null)
    try {
      const res = await pollApi.close(pollId)
      if (res.success) setPolls(prev => prev.map(p => p.id === pollId ? res.data : p))
      else toast('Could not close the poll — try again.', 'error')
    } catch {
      toast('Could not close the poll — try again.', 'error')
    }
  }

  const toggleRow = (
    label: string,
    desc: string,
    checked: boolean,
    onChange: (v: boolean) => void,
  ) => (
    <label className="flex items-center gap-3 min-h-[44px] cursor-pointer py-1">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="w-5 h-5 rounded shrink-0 accent-[var(--accent-primary)]"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium leading-tight">{label}</span>
        <span className="block text-xs text-muted-foreground leading-tight">{desc}</span>
      </span>
    </label>
  )

  return (
    <div className="flex flex-col h-full bg-card">
      <div className="flex items-center justify-between px-3 py-1 border-b shrink-0">
        <h3 className="font-semibold flex items-center gap-2 text-[15px]"><BarChart3 className="w-4 h-4" aria-hidden="true" /> Polls</h3>
        <div className="flex gap-1">
          <button onClick={() => setShowCreate(!showCreate)} aria-label="Create poll" aria-expanded={showCreate} className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-muted"><Plus className="w-5 h-5" aria-hidden="true" /></button>
          <button onClick={onClose} aria-label="Close polls" className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-muted"><X className="w-5 h-5" aria-hidden="true" /></button>
        </div>
      </div>
      {/* Bottom padding keeps the last card clear of the composer/safe area. */}
      <div className="flex-1 overflow-y-auto p-3 pb-24 space-y-3">
        {showCreate && (
          <div className="p-3.5 rounded-2xl border bg-background space-y-3">
            <div>
              <label htmlFor="poll-question" className="text-xs font-semibold text-muted-foreground">Question</label>
              <input
                id="poll-question"
                aria-label="Poll question"
                value={question}
                maxLength={500}
                onChange={e => setQuestion(e.target.value)}
                placeholder="Ask a question… or a topic for AI ideas"
                className="mt-1 w-full px-3.5 min-h-[48px] rounded-xl bg-muted text-[15px] outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            {cover && (
              <div className="relative">
                <img src={cover} alt="Poll cover" className="w-full h-36 object-cover rounded-xl border border-border/60" />
                <button
                  onClick={() => setCover(null)}
                  aria-label="Remove cover image"
                  className="absolute top-2 right-2 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-black/60 text-white"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={handleSuggest}
                disabled={!question.trim() || suggesting}
                aria-label="Suggest poll options with AI"
                className="flex items-center gap-1.5 px-3.5 rounded-xl bg-primary/10 text-primary text-[13px] font-semibold hover:bg-primary/20 transition disabled:opacity-40 min-h-[44px]"
              >
                {suggesting ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Sparkles className="w-4 h-4" aria-hidden="true" />}
                {suggesting ? 'Thinking…' : 'Suggest with AI'}
              </button>
              <button
                onClick={() => void handleGenerateImage('cover')}
                disabled={generatingIdx != null || !question.trim()}
                aria-label="Generate cover image with AI"
                className="flex items-center gap-1.5 px-3.5 rounded-xl bg-primary/10 text-primary text-[13px] font-semibold hover:bg-primary/20 transition disabled:opacity-40 min-h-[44px]"
              >
                {generatingIdx === 'cover' ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ImageIcon className="w-4 h-4" aria-hidden="true" />}
                {generatingIdx === 'cover' ? 'Generating…' : cover ? 'New AI cover' : 'AI cover image'}
              </button>
              <button
                onClick={handleSurprise}
                aria-label="Surprise me with a Would You Rather poll"
                className="flex items-center gap-1.5 px-3.5 rounded-xl bg-muted text-[13px] font-semibold hover:bg-accent transition min-h-[44px]"
              >
                <Dices className="w-4 h-4" aria-hidden="true" />
                Surprise me
              </button>
            </div>
            {suggestError && <p className="text-xs text-destructive" role="alert">{suggestError}</p>}

            <div className="space-y-2">
              <p className="text-xs font-semibold text-muted-foreground">Options</p>
              {options.map((opt, i) => (
                <div key={i} className="rounded-xl bg-muted/60 p-2 space-y-2">
                  <div className="flex items-center gap-1.5">
                    {opt.image && (
                      <span className="relative shrink-0">
                        <img src={opt.image} alt="" className="w-11 h-11 rounded-lg object-cover border border-border/60" />
                        <button
                          onClick={() => setOption(i, { image: null })}
                          aria-label={`Remove image from option ${i + 1}`}
                          className="absolute -top-2 -right-2 min-w-[28px] min-h-[28px] flex items-center justify-center rounded-full bg-black/70 text-white"
                        >
                          <X className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </span>
                    )}
                    <input
                      aria-label={`Poll option ${i + 1}`}
                      value={opt.text}
                      maxLength={500}
                      onChange={e => setOption(i, { text: e.target.value })}
                      placeholder={`Option ${i + 1}`}
                      className="flex-1 min-w-0 px-3 min-h-[44px] rounded-lg bg-background text-[15px] outline-none focus:ring-2 focus:ring-primary"
                    />
                    <button
                      onClick={() => void handleGenerateImage(i)}
                      disabled={generatingIdx != null}
                      aria-label={`Generate AI image for option ${i + 1}`}
                      title="Generate an AI image for this option"
                      className="rounded-lg bg-background text-primary hover:bg-accent transition disabled:opacity-40 shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center"
                    >
                      {generatingIdx === i ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : opt.image ? <RefreshCw className="w-4 h-4" aria-hidden="true" /> : <Sparkles className="w-4 h-4" aria-hidden="true" />}
                    </button>
                    <button
                      onClick={() => pickPhoto(i)}
                      disabled={uploadingIdx != null}
                      aria-label={`Add photo to option ${i + 1}`}
                      title="Upload a photo for this option"
                      className="rounded-lg bg-background text-muted-foreground hover:text-primary hover:bg-accent transition disabled:opacity-40 shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center"
                    >
                      {uploadingIdx === i ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ImageIcon className="w-4 h-4" aria-hidden="true" />}
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={() => moveOption(i, -1)} disabled={i === 0} aria-label={`Move option ${i + 1} up`} className="min-w-[44px] min-h-[36px] flex items-center justify-center rounded-lg text-muted-foreground hover:bg-accent disabled:opacity-30">
                      <ChevronUp className="w-4 h-4" aria-hidden="true" />
                    </button>
                    <button onClick={() => moveOption(i, 1)} disabled={i === options.length - 1} aria-label={`Move option ${i + 1} down`} className="min-w-[44px] min-h-[36px] flex items-center justify-center rounded-lg text-muted-foreground hover:bg-accent disabled:opacity-30">
                      <ChevronDown className="w-4 h-4" aria-hidden="true" />
                    </button>
                    {options.length > 2 && (
                      <button onClick={() => setOptions(options.filter((_, j) => j !== i))} aria-label={`Remove option ${i + 1}`} className="ml-auto min-w-[44px] min-h-[36px] flex items-center justify-center rounded-lg text-muted-foreground hover:text-destructive hover:bg-accent">
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <input ref={photoRef} type="file" accept="image/*" aria-label="Option photo" className="hidden" onChange={(e) => handlePhoto(e.target.files?.[0])} />
            {photoError && <p className="text-xs text-destructive" role="alert">{photoError}</p>}
            {options.length < 10 && (
              <button onClick={() => setOptions([...options, emptyOption()])} className="flex items-center gap-1 text-sm font-semibold text-primary min-h-[44px] px-1">
                <Plus className="w-4 h-4" aria-hidden="true" /> Add option
              </button>
            )}

            <div>
              <p className="text-xs font-semibold text-muted-foreground mb-1.5">Deadline</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Poll deadline">
                {DURATIONS.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => setDuration(d.id)}
                    aria-pressed={duration === d.id}
                    className={`px-3 min-h-[40px] rounded-full text-[13px] font-medium transition ${duration === d.id ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-accent'}`}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="divide-y divide-border/60">
              {toggleRow('Allow multiple choices', 'People can pick more than one option', isMultiple, setIsMultiple)}
              {toggleRow('Anonymous voting', 'Nobody sees who voted for what', isAnonymous, setIsAnonymous)}
              {toggleRow('Quiz mode', 'One correct answer, revealed after voting', isQuiz, setIsQuiz)}
            </div>
            {isQuiz && (
              <label className="block text-xs">
                <span className="text-muted-foreground font-semibold">Correct answer</span>
                <select
                  aria-label="Correct answer"
                  value={Math.min(correctPos, Math.max(options.length - 1, 0))}
                  onChange={e => setCorrectPos(Number(e.target.value))}
                  className="mt-1 w-full px-3 min-h-[44px] rounded-lg bg-muted text-sm outline-none"
                >
                  {options.map((o, i) => (
                    <option key={i} value={i}>{o.text.trim() || (o.image ? `Photo ${i + 1}` : `Option ${i + 1}`)}</option>
                  ))}
                </select>
              </label>
            )}
            {hint && <p className="text-xs text-muted-foreground" role="status">{hint}</p>}
            <button
              onClick={handleCreate}
              disabled={!!hint || busy}
              className="w-full min-h-[48px] rounded-xl bg-primary text-primary-foreground text-[15px] font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {loading ? 'Creating…' : 'Create Poll'}
            </button>
          </div>
        )}
        {loadError && (
          <div className="text-center py-8" role="alert">
            <p className="text-sm font-semibold">Could not load polls</p>
            <p className="text-xs text-muted-foreground mt-1">Check your connection and try again.</p>
            <button onClick={() => void loadPolls()} className="mt-3 px-4 min-h-[44px] rounded-lg bg-primary text-primary-foreground text-sm font-medium">Retry</button>
          </div>
        )}
        {!loadError && polls.length === 0 && !showCreate && (
          <div className="text-center py-10 px-4">
            <BarChart3 className="w-10 h-10 mx-auto mb-3 opacity-30" aria-hidden="true" />
            <p className="text-[15px] font-semibold">No polls yet</p>
            <p className="text-sm text-muted-foreground mt-1">Ask the group anything — AI can suggest options and images.</p>
            <button onClick={() => setShowCreate(true)} className="mt-4 px-5 min-h-[48px] rounded-xl bg-primary text-primary-foreground text-sm font-semibold">
              Create a poll
            </button>
          </div>
        )}
        {polls.map(poll => (
          <PollCard
            key={poll.id}
            poll={poll}
            userId={user?.id}
            onVote={handleVote}
            onDelete={(id) => setDeleteTarget(id)}
            onClosePoll={poll.creator_id === user?.id ? (id) => setCloseTarget(id) : undefined}
          />
        ))}
      </div>
      {closeTarget != null && (
        <ConfirmDialog
          title="Close this poll?"
          body="No more votes will be accepted."
          confirmLabel="Close poll"
          onCancel={() => setCloseTarget(null)}
          onConfirm={() => void doClose()}
        />
      )}
      {deleteTarget != null && (
        <ConfirmDialog
          title="Delete this poll?"
          body="The poll and its votes will be removed for everyone."
          confirmLabel="Delete poll"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void doDelete()}
        />
      )}
    </div>
  )
}

export function PollCard({ poll, userId, onVote, onDelete, onClosePoll }: { poll: Poll, userId?: number, onVote: (id: number, opts: number[]) => void, onDelete: (id: number) => void, onClosePoll?: (id: number) => void }) {
  const pollOptions = Array.isArray(poll.options) ? poll.options : []
  const propVotes = pollOptions.filter(o => (o.voter_ids || []).includes(userId!)).map(o => o.id)
  // Anonymous broadcasts carry no voter ids, so remember our own submitted
  // vote locally — otherwise "Voted" would vanish when someone else votes.
  const [submittedVotes, setSubmittedVotes] = useState<number[]>([])
  const myVotes = Array.from(new Set([...propVotes, ...submittedVotes]))
  const [selected, setSelected] = useState<number[]>(myVotes)
  const hasVoted = myVotes.length > 0
  const isClosed = !!(poll.closes_at && new Date(poll.closes_at) < new Date())
  const isQuiz = poll.correct_option_id != null
  const revealed = (hasVoted || isClosed) && isQuiz
  const iWasRight = revealed && myVotes.includes(poll.correct_option_id!)
  const showResults = hasVoted || isClosed
  const leading = showResults && poll.total_votes > 0
    ? Math.max(...pollOptions.map((o) => o.vote_count))
    : 0
  const toast = useToastStore((s) => s.push)

  const toggleOption = (optId: number) => {
    if (hasVoted || isClosed) return
    if (poll.is_multiple_choice) {
      setSelected(s => s.includes(optId) ? s.filter(x => x !== optId) : [...s, optId])
    } else {
      setSelected([optId])
    }
  }

  const submitVote = () => {
    if (selected.length === 0) return
    setSubmittedVotes(selected)
    onVote(poll.id, selected)
  }

  const shareResults = async () => {
    const lines = pollOptions.map((o) => {
      const m = splitOptionMedia(o.text)
      const pct = poll.total_votes > 0 ? Math.round((o.vote_count / poll.total_votes) * 100) : 0
      return `${m.text || 'Photo'} — ${o.vote_count} (${pct}%)`
    })
    const text = `📊 ${poll.question}\n${lines.join('\n')}\n${poll.total_votes} vote${poll.total_votes !== 1 ? 's' : ''} on Kronizen`
    try {
      if (navigator.share) await navigator.share({ title: poll.question, text })
      else {
        await navigator.clipboard.writeText(text)
        toast('Poll results copied.', 'success')
      }
    } catch { /* user cancelled the share sheet */ }
  }

  const deadlineLabel = poll.closes_at && !isClosed
    ? `Closes ${new Date(poll.closes_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
    : null

  return (
    <div className="kryzen-feature-card space-y-2.5">
      {poll.cover_image_url && (
        <img src={poll.cover_image_url} alt="" loading="lazy" className="w-full h-36 object-cover rounded-xl border border-border/60" />
      )}
      <div className="flex items-start justify-between gap-2">
        <p className="text-[15px] font-semibold leading-snug min-w-0 break-words">{poll.question}</p>
        <span className="flex items-center gap-1.5 shrink-0">
          {hasVoted && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-primary/10 text-primary font-semibold">Voted</span>
          )}
          {isClosed && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground font-semibold">Closed</span>
          )}
        </span>
      </div>
      <p className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-1.5">
        <span>{poll.total_votes} vote{poll.total_votes !== 1 ? 's' : ''}</span>
        {poll.is_multiple_choice && <span>• Multiple choice</span>}
        {poll.is_anonymous && (
          <span className="inline-flex items-center gap-1"><EyeOff className="w-3 h-3" aria-hidden="true" /> Anonymous</span>
        )}
        {deadlineLabel && <span>• {deadlineLabel}</span>}
      </p>
      <div className="space-y-1.5" role="group" aria-label={`Poll: ${poll.question}`}>
        {pollOptions.map(opt => {
          const pct = poll.total_votes > 0 ? Math.round((opt.vote_count / poll.total_votes) * 100) : 0
          const isSelected = selected.includes(opt.id)
          const isMyVote = myVotes.includes(opt.id)
          const media = splitOptionMedia(opt.text)
          const img = opt.image_url || media.img
          const label = media.text || 'Photo'
          const isLeading = showResults && leading > 0 && opt.vote_count === leading
          return (
            <button
              key={opt.id}
              onClick={() => toggleOption(opt.id)}
              aria-pressed={isSelected || isMyVote}
              disabled={hasVoted || isClosed}
              className={`w-full relative rounded-xl p-3 min-h-[48px] text-left text-sm border transition ${isSelected && !hasVoted ? 'border-primary bg-primary/5' : isMyVote ? 'border-primary bg-primary/10' : 'border-muted hover:border-primary/50'} ${hasVoted || isClosed ? 'cursor-default' : ''}`}
            >
              {showResults && (
                <div className="absolute inset-0 rounded-xl overflow-hidden" aria-hidden="true">
                  <div className={`h-full transition-[width] duration-700 ease-out ${isMyVote ? 'bg-primary/15' : isLeading ? 'bg-primary/10' : 'bg-muted/50'}`} style={{ width: `${pct}%` }} />
                </div>
              )}
              <span className="relative flex items-center justify-between gap-2">
                <span className="flex items-center gap-2.5 min-w-0">
                  {showResults && isMyVote && <Check className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />}
                  {img && (
                    <img src={img} alt="" loading="lazy" className="w-14 h-14 rounded-lg object-cover shrink-0 border border-border/60" />
                  )}
                  <span className="min-w-0 break-words [overflow-wrap:break-word]">{label}</span>
                  {revealed && poll.correct_option_id === opt.id && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-semibold shrink-0">✓ Correct</span>
                  )}
                </span>
                {showResults && (
                  <span className={`text-xs shrink-0 tabular-nums ${isLeading ? 'font-bold text-primary' : 'text-muted-foreground'}`}>
                    {opt.vote_count} · {pct}%
                  </span>
                )}
              </span>
            </button>
          )
        })}
      </div>
      {!hasVoted && !isClosed && selected.length > 0 && (
        <button onClick={submitVote} className="w-full min-h-[48px] py-2.5 rounded-xl bg-primary text-primary-foreground text-sm font-semibold">Submit Vote</button>
      )}
      {revealed && (
        <p className={`text-xs font-medium ${iWasRight ? 'text-emerald-500' : 'text-muted-foreground'}`}>
          {iWasRight ? 'Correct!' : 'Not quite — answer revealed above'}
        </p>
      )}
      {hasVoted && (
        <div className="text-[11px] text-muted-foreground break-words">
          Your vote{myVotes.length !== 1 ? 's' : ''}: {pollOptions.filter(o => myVotes.includes(o.id)).map(o => splitOptionMedia(o.text).text || 'Photo').join(', ')}
        </div>
      )}
      <div className="flex items-center gap-1 pt-0.5">
        <button onClick={() => void shareResults()} aria-label="Share poll results" className="flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-primary transition">
          <Share2 className="w-3.5 h-3.5" aria-hidden="true" /> Share results
        </button>
        {/* Caller decides who may close (creator, or channel owner). */}
        {!isClosed && onClosePoll && (
          <button onClick={() => onClosePoll(poll.id)} aria-label="Close poll" className="px-3 min-h-[44px] rounded-lg text-xs font-semibold text-muted-foreground hover:bg-accent transition">
            Close poll
          </button>
        )}
        {userId != null && poll.creator_id === userId && (
          <button onClick={() => onDelete(poll.id)} aria-label="Delete poll" className="ml-auto flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-xs font-semibold text-muted-foreground hover:bg-accent hover:text-destructive transition">
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" /> Delete
          </button>
        )}
      </div>
    </div>
  )
}
