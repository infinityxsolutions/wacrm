// ============================================================
// Lead qualification. Pure functions, no I/O.
//
// A business lists the things it needs to know about a lead before a call or
// a booking is worth it (treatment, location, preferred time, ...). The AI
// asks them one at a time and may only save an answer that fits the field:
// a choice must be one of the owner's choices, yes/no must be yes or no, and
// free text is trimmed and capped. The score and status are computed here
// in code from what was actually saved, never claimed by the model.
// ============================================================

export type QualKind = 'text' | 'choice' | 'yesno'

export interface QualField {
  id: string
  key: string
  label: string
  /** How the AI should ask it, in the owner's words (may be empty). */
  question: string
  kind: QualKind
  choices: readonly string[]
  required: boolean
}

export type QualStatus = 'new' | 'qualifying' | 'qualified' | 'ready'
export type Answers = Readonly<Record<string, string>>

export const MAX_ANSWER = 200
const YES = new Set(['yes', 'y', 'yeah', 'yep', 'true', 'haan', 'ha', 'ok', 'sure'])
const NO = new Set(['no', 'n', 'nope', 'false', 'nahi', 'nahin'])

/** Check an answer against its field. Returns the value to store, or null when it does not fit. */
export function normalizeAnswer(field: Pick<QualField, 'kind' | 'choices'>, raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value) return null
  if (field.kind === 'yesno') {
    const v = value.toLowerCase()
    if (YES.has(v)) return 'yes'
    if (NO.has(v)) return 'no'
    return null
  }
  if (field.kind === 'choice') {
    const v = value.toLowerCase()
    return field.choices.find((c) => c.toLowerCase() === v) ?? null
  }
  return value.slice(0, MAX_ANSWER)
}

/** Find the field the model meant: by exact key, otherwise by its label. */
export function findField(fields: readonly QualField[], ref: unknown): QualField | null {
  if (typeof ref !== 'string') return null
  const r = ref.trim().toLowerCase()
  if (!r) return null
  return fields.find((f) => f.key === r) ?? fields.find((f) => f.label.trim().toLowerCase() === r) ?? null
}

const isAnswered = (answers: Answers, key: string) => typeof answers[key] === 'string' && answers[key]!.trim() !== ''

/**
 * Score 0-100 and status from the saved answers.
 *   coverage = answered required fields / required fields
 *              (when none are required: answered fields / all fields)
 *   score    = 70 * coverage, plus 30 when the person said they want to book
 *   status   = new (nothing yet) -> qualifying -> qualified (all required
 *              answered) -> ready (qualified and wants to book)
 */
export function scoreLead(
  fields: readonly QualField[],
  answers: Answers,
  ready: boolean,
): { score: number; status: QualStatus } {
  const required = fields.filter((f) => f.required)
  const pool = required.length > 0 ? required : fields
  const answered = pool.filter((f) => isAnswered(answers, f.key)).length
  const coverage = pool.length === 0 ? 0 : answered / pool.length
  const anyAnswer = fields.some((f) => isAnswered(answers, f.key))
  const score = Math.min(100, Math.round(70 * coverage) + (ready ? 30 : 0))
  let status: QualStatus
  if (coverage === 1 && pool.length > 0) status = ready ? 'ready' : 'qualified'
  else if (anyAnswer || ready) status = 'qualifying'
  else status = 'new'
  return { score, status }
}

/** The instructions that tell the AI what to find out next. Empty when there are no fields. */
export function renderQualificationPrompt(fields: readonly QualField[], answers: Answers, ready: boolean): string {
  if (fields.length === 0) return ''
  const known = fields.filter((f) => isAnswered(answers, f.key))
  const missing = fields.filter((f) => !isAnswered(answers, f.key))
  const lines = [
    'Lead qualification. Find out the points below through natural conversation, one question per message, never as a form. Do not ask again for anything already known.',
  ]
  if (known.length > 0) lines.push(`Already known: ${known.map((f) => `${f.label}: ${answers[f.key]}`).join('; ')}.`)
  if (missing.length > 0) {
    lines.push('Still to find out, in this order:')
    missing.forEach((f, i) => {
      const hint = f.question.trim() ? ` Ask it like: "${f.question.trim()}".` : ''
      const opts = f.kind === 'choice' ? ` Options: ${f.choices.join(', ')}.` : f.kind === 'yesno' ? ' Answer is yes or no.' : ''
      lines.push(`${i + 1}. ${f.label} (key "${f.key}")${f.required ? '' : ' [optional]'}.${hint}${opts}`)
    })
  } else {
    lines.push('Everything is known. Move to the next step: help the customer book or answer what they ask.')
  }
  lines.push(
    ready
      ? 'The customer has said they want to book.'
      : 'If the customer clearly says they want to book, come in, or buy, record it with the ready_to_book action.',
  )
  return lines.join('\n')
}
