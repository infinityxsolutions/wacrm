import type { QualKind } from './qualification'

// Parsing and validation of the questions an owner sets up. Pure.

export interface FieldInput {
  /** Set on create only; a key never changes after that (answers are stored under it). */
  key: string
  label: string
  question: string
  kind: QualKind
  choices: string[]
  required: boolean
  active: boolean
}

export type FieldParse = { ok: true; value: FieldInput } | { ok: false }

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/
const KINDS: readonly QualKind[] = ['text', 'choice', 'yesno']

/** "Preferred time" -> "preferred_time". Always a valid key. */
export function slugKey(label: string): string {
  const s = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/g, '')
  if (!s) return 'question'
  return /^[a-z]/.test(s) ? s : `q_${s}`.slice(0, 40)
}

function readChoices(v: unknown): string[] | null {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]/) : []
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') return null
    const c = item.trim()
    if (!c) continue
    if (c.length > 40) return null
    if (!out.some((o) => o.toLowerCase() === c.toLowerCase())) out.push(c)
  }
  return out
}

export function parseFieldInput(body: unknown): FieldParse {
  if (typeof body !== 'object' || body === null) return { ok: false }
  const b = body as Record<string, unknown>
  const label = typeof b.label === 'string' ? b.label.trim() : ''
  const question = typeof b.question === 'string' ? b.question.trim() : ''
  if (label.length < 1 || label.length > 60 || question.length > 200) return { ok: false }
  const kind = b.kind === undefined ? 'text' : b.kind
  if (typeof kind !== 'string' || !KINDS.includes(kind as QualKind)) return { ok: false }
  let choices: string[] = []
  if (kind === 'choice') {
    const read = readChoices(b.choices)
    if (!read || read.length < 2 || read.length > 10) return { ok: false }
    choices = read
  }
  for (const flag of ['required', 'active'] as const) {
    if (b[flag] !== undefined && typeof b[flag] !== 'boolean') return { ok: false }
  }
  const rawKey = typeof b.key === 'string' ? b.key.trim() : ''
  if (rawKey && !KEY_RE.test(rawKey)) return { ok: false }
  return {
    ok: true,
    value: {
      key: rawKey || slugKey(label),
      label,
      question,
      kind: kind as QualKind,
      choices,
      required: b.required !== false,
      active: b.active !== false,
    },
  }
}
