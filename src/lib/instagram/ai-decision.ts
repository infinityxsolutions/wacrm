import { HANDOFF_SENTINEL } from '@/lib/ai/defaults'
import { EMPTY_MENU, matchByName, type AgentMenu, type MenuStage, type MenuTag } from '@/lib/agent/menu'
import { parseLeadPhone } from './lead-phone'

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

export interface AgentDecision {
  /** Text to send to the customer (may be empty when handing over). */
  reply: string
  actions: AgentAction[]
  handoff: boolean
  /** Actions the model proposed that failed validation (logged, never run). */
  rejected: string[]
}

const MAX_REPLY = 1000
const MAX_NOTE = 200
const MAX_ACTIONS = 6

function extractJson(raw: string): unknown | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    return JSON.parse(raw.slice(start, end + 1))
  } catch {
    return null
  }
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/**
 * Turn the model's raw output into a validated decision. Never throws.
 * Plain text (no JSON) is accepted as a plain reply; unreadable JSON hands
 * over to a person rather than guessing.
 */
export function parseDecision(raw: string, menu: AgentMenu = EMPTY_MENU): AgentDecision {
  const decision: AgentDecision = { reply: '', actions: [], handoff: false, rejected: [] }
  if (raw.includes(HANDOFF_SENTINEL)) {
    decision.handoff = true
    decision.actions.push({ type: 'handoff', reason: 'The AI was not confident it could help.' })
    return decision
  }

  const json = extractJson(raw)
  if (json === null) {
    // No JSON at all: a plain-text reply is fine, but text that looks like
    // broken JSON is not something to send to a customer.
    const text = raw.trim()
    if (!text || text.includes('{') || text.includes('}')) {
      decision.handoff = true
      decision.actions.push({ type: 'handoff', reason: 'The AI reply could not be read.' })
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
