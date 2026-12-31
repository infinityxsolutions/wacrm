import { HANDOFF_SENTINEL } from '@/lib/ai/defaults'
import { EMPTY_MENU, matchByName, type AgentMenu, type MenuStage, type MenuTag } from './menu'
import { parseLeadPhone } from './lead-phone'
import { findField, normalizeAnswer, type QualField } from './qualification'
import { findSlot, type Slot } from '@/lib/appointments/slots'
import type { Refusal } from '@/lib/nurture/refusal'

// ============================================================
// The AI does not act directly. It proposes a decision as JSON; this module
// validates every part of it. Only the actions listed here exist, each one is
// checked (a phone number must really parse as one), counts are capped, and
// anything unexpected is dropped. The owner stays in control of what the AI
// can do; the model only chooses among the permitted options.
// ============================================================

export type AgentAction =
    | { type: 'capture_phone'; phone: string }
  | { type: 'add_note'; text: string }
  | { type: 'handoff'; reason: string }
  | { type: 'tag_contact'; tag: MenuTag }
  | { type: 'move_deal'; stage: MenuStage }
  | { type: 'save_answer'; field: QualField; value: string }
  | { type: 'ready_to_book' }
  | { type: 'book_appointment'; slot: Slot; service: string }
  | { type: 'mark_refusal'; level: Refusal }

export interface AgentDecision {
    /** Text to send to the customer (may be empty when handing over). */
  reply: string
    actions: AgentAction[]
    handoff: boolean
    /** The answer was broken JSON, so this hand-over is a glitch, not the model's choice: worth one more try. */
  unreadable: boolean
    /** Actions the model proposed that failed validation (logged, never run). */
  rejected: string[]
}

const MAX_REPLY = 1000
const MAX_NOTE = 200
const MAX_SERVICE = 80
const MAX_ACTIONS = 6

/**
 * Models often write a multi-line reply with real line breaks inside the JSON
 * string, which JSON forbids. Escape control characters found inside strings so
 * such an answer parses; everything outside strings is left alone.
 */
function escapeControlChars(json: string): string {
  let out = ''
  let inString = false
  for (let i = 0; i < json.length; i++) {
    const c = json[i]!
    if (inString && c === '\\') {
      out += c + (json[++i] ?? '')
      continue
    }
    if (c === '"') inString = !inString
    out += inString && c < ' ' ? JSON.stringify(c).slice(1, -1) : c
  }
  return out
}

export function extractJson(raw: string): unknown | null {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start === -1 || end <= start) return null
    try {
          return JSON.parse(escapeControlChars(raw.slice(start, end + 1)))
    } catch {
          return null
    }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/**
   * Recovers a usable reply when the model's JSON didn't quite parse - a
   * truncated response, or an unescaped quote inside the reply text, are
   * common and otherwise throw away a perfectly good answer. Never recovers
   * actions (capture_phone, move_deal, ...): those stay off unless the JSON
   * parsed cleanly, so a malformed response can only under-act, never over-act.
   */
function recoverReply(raw: string): string | null {
    const m = raw.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)"/)
    if (!m) return null
    try {
          const text = JSON.parse(escapeControlChars(`"${m[1]}"`))
          return typeof text === 'string' ? text : null
    } catch {
          return null
    }
}

/**
 * Turn the model's raw output into a validated decision. Never throws.
 * Plain text (no JSON) is accepted as a plain reply; JSON that doesn't fully
 * parse still has its "reply" text recovered when possible, so a truncated
 * or slightly malformed response reaches the customer instead of silently
 * handing the chat to a person.
 */
export interface BookingChoices {
    /** Every slot that is bookable right now; a proposed time must be exactly one of these. */
  slots: readonly Slot[]
    /** The business time zone, for reading a slot written as local date and time. */
  timeZone: string
}

const SLOT_NOT_FREE = 'book_appointment: that time is not available'

/** The model tried to book a time that isn't free, so its reply may claim a booking that doesn't exist. */
export function bookingRefused(decision: AgentDecision): boolean {
    return decision.rejected.includes(SLOT_NOT_FREE) && !decision.actions.some((a) => a.type === 'book_appointment')
}

/** Added to the prompt when the previous answer could not be read. */
export const UNREADABLE_NUDGE =
  'Your previous answer was not valid JSON and could not be read. Answer again with ONE complete JSON object in the shape above. Write line breaks inside "reply" as \\n.'

export function parseDecision(
    raw: string,
    menu: AgentMenu = EMPTY_MENU,
    fields: readonly QualField[] = [],
    booking: BookingChoices | null = null,
): AgentDecision {
    const decision: AgentDecision = { reply: '', actions: [], handoff: false, unreadable: false, rejected: [] }
    if (raw.includes(HANDOFF_SENTINEL)) {
          decision.handoff = true
          decision.actions.push({ type: 'handoff', reason: 'The AI was not confident it could help.' })
          return decision
    }

  const json = extractJson(raw)
    if (json === null) {
          // No JSON at all: a plain-text reply is fine, but text that looks like
      // broken JSON needs its reply field recovered before we give up on it.
      const text = raw.trim()
          if (!text) {
                  decision.handoff = true
                  decision.actions.push({ type: 'handoff', reason: 'The AI produced no reply.' })
          } else if (text.includes('{') || text.includes('}')) {
                  const recovered = recoverReply(text)
                  if (recovered && recovered.trim()) {
                            decision.reply = recovered.trim().slice(0, MAX_REPLY)
                  } else {
                            decision.handoff = true
                            decision.unreadable = true
                            decision.actions.push({ type: 'handoff', reason: 'The AI reply could not be read.' })
                  }
          } else {
                  decision.reply = text.slice(0, MAX_REPLY)
          }
          return decision
    }

  const obj = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>
    decision.reply = str(obj.reply, MAX_REPLY)

  const all = Array.isArray(obj.actions) ? obj.actions : []
      // Extra actions are dropped, but never silently: the owner sees them in the log.
      if (all.length > MAX_ACTIONS) decision.rejected.push(`too many actions: ${all.length - MAX_ACTIONS} ignored`)
    const proposed = all.slice(0, MAX_ACTIONS)
    for (const item of proposed) {
          const a = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
          if (a.type === 'capture_phone') {
                  const phone = typeof a.phone === 'string' ? parseLeadPhone(a.phone) : null
                  if (phone) decision.actions.push({ type: 'capture_phone', phone })
                  else decision.rejected.push('capture_phone: not a valid phone number')
          } else if (a.type === 'add_note') {
                  const text = str(a.text, MAX_NOTE)
                  if (text) decision.actions.push({ type: 'add_note', text })
                  else decision.rejected.push('add_note: empty note')
          } else if (a.type === 'tag_contact') {
                  const tag = matchByName(menu.tags, a.tag)
                  if (tag) decision.actions.push({ type: 'tag_contact', tag })
                  else decision.rejected.push(`tag_contact: "${str(a.tag, 40)}" is not an allowed tag`)
          } else if (a.type === 'move_deal') {
                  const stage = matchByName(menu.stages, a.stage)
                  if (stage) decision.actions.push({ type: 'move_deal', stage })
                  else decision.rejected.push(`move_deal: "${str(a.stage, 40)}" is not an allowed stage`)
          } else if (a.type === 'save_answer') {
                  const field = findField(fields, a.field)
                  const value = field ? normalizeAnswer(field, a.value) : null
                  if (field && value) decision.actions.push({ type: 'save_answer', field, value })
                  else if (!field) decision.rejected.push(`save_answer: "${str(a.field, 40)}" is not a question you set up`)
                  else decision.rejected.push(`save_answer: that answer does not fit "${field.label}"`)
          } else if (a.type === 'ready_to_book') {
                  if (fields.length > 0) decision.actions.push({ type: 'ready_to_book' })
                  else decision.rejected.push('ready_to_book: lead qualification is not set up')
          } else if (a.type === 'book_appointment') {
                  const slot = booking ? findSlot(booking.slots, a.slot, booking.timeZone) : null
                  if (!booking) decision.rejected.push('book_appointment: booking is not set up')
                  else if (!slot) decision.rejected.push(SLOT_NOT_FREE)
                  else if (decision.actions.some((x) => x.type === 'book_appointment')) decision.rejected.push('book_appointment: only one booking per message')
                  else decision.actions.push({ type: 'book_appointment', slot, service: str(a.service, MAX_SERVICE) })
          } else if (a.type === 'mark_refusal') {
                  if (a.level === 'soft' || a.level === 'hard') decision.actions.push({ type: 'mark_refusal', level: a.level })
                  else decision.rejected.push('mark_refusal: level must be soft or hard')
          } else if (a.type === 'handoff') {
                  decision.actions.push({ type: 'handoff', reason: str(a.reason, MAX_NOTE) || 'The AI asked for a person to take over.' })
          } else {
                  decision.rejected.push(`unknown action: ${String(a.type).slice(0, 40)}`)
          }
    }

  decision.handoff = obj.handoff === true || decision.actions.some((a) => a.type === 'handoff')
    if (decision.handoff) decision.reply = ''
    else if (!decision.reply && decision.actions.length === 0) {
          // Nothing to say and nothing to do: let a person look.
      decision.handoff = true
          decision.actions.push({ type: 'handoff', reason: 'The AI produced no reply.' })
    }
    return decision
}
