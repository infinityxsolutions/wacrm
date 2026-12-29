import { EMPTY_MENU, matchByName, type AgentMenu } from '@/lib/agent/menu'
import { extractAmounts } from '@/lib/instagram/price-guard'
import { askAtRound, evaluateOffer, findFloorBreach, type PriceBand, type PriceListing } from '@/lib/pricing/negotiate'
import type { ChatMessage } from '@/lib/ai/types'
import { wantsNoCall } from './optout'
import { LINES } from './script'

// ============================================================
// The voice agent's brain for a call-back. Pure apart from the injected `generate`.
//
// The model only PROPOSES a turn as JSON: what to say and which actions it wants.
// This module validates every part of it. Only the actions listed here exist, a
// service must be on the owner's price list, and every price the AI says is checked
// in code: the numbers it may say are the list price, the price it is currently
// allowed to ask, and a quote already agreed. The owner's private minimum is never
// put in the prompt, and a price offered by the caller is judged by `evaluateOffer`,
// not by the model. A reply that breaks any of this is replaced with a safe line.
// ============================================================

export const MAX_TURNS = 14
const MAX_SAY = 400
const MAX_NOTE = 200
const MAX_REASON = 160
const MAX_ACTIONS = 5
const MAX_NOTES = 10
const MAX_TAGS = 5

export interface CallState {
  /** Concessions made so far, per service (lowercase name). */
  rounds: Record<string, number>
  /** Agreed quotes in paise, per service (lowercase name). */
  quotes: Record<string, number>
  notes: string[]
  /** Tag names the AI chose from the owner's menu; applied to the contact after the call. */
  tags: string[]
  /** The deal stage name it chose from the menu; applied to the contact's open deal after the call. */
  stage: string | null
  handedOver: string | null
  optedOut: boolean
  turns: number
}

export const EMPTY_CALL_STATE: CallState = { rounds: {}, quotes: {}, notes: [], tags: [], stage: null, handedOver: null, optedOut: false, turns: 0 }

const key = (name: string) => name.trim().toLowerCase()

function numberMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return out
  for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[k] = n
  }
  return out
}

/** Reads the state saved on the call row. Anything unexpected falls back to an empty field. */
export function parseCallState(raw: unknown): CallState {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...EMPTY_CALL_STATE, rounds: {}, quotes: {}, notes: [], tags: [] }
  const o = raw as Record<string, unknown>
  return {
    rounds: numberMap(o.rounds),
    quotes: numberMap(o.quotes),
    notes: Array.isArray(o.notes) ? o.notes.filter((n): n is string => typeof n === 'string').slice(0, MAX_NOTES) : [],
    tags: Array.isArray(o.tags) ? o.tags.filter((n): n is string => typeof n === 'string' && n.length > 0).slice(0, MAX_TAGS) : [],
    stage: typeof o.stage === 'string' && o.stage ? o.stage.slice(0, 80) : null,
    handedOver: typeof o.handedOver === 'string' && o.handedOver ? o.handedOver.slice(0, MAX_REASON) : null,
    optedOut: o.optedOut === true,
    turns: typeof o.turns === 'number' && Number.isFinite(o.turns) && o.turns >= 0 ? Math.floor(o.turns) : 0,
  }
}

// ---------- decision ----------

export type VoiceAction =
  | { type: 'customer_offer'; service: string; amountMinor: number }
  | { type: 'accept_quote'; service: string }
  | { type: 'add_note'; text: string }
  | { type: 'tag_contact'; tag: string }
  | { type: 'move_deal'; stage: string }
  | { type: 'handoff'; reason: string }
  | { type: 'opt_out' }
  | { type: 'end_call' }

export interface VoiceDecision {
  say: string
  actions: VoiceAction[]
  /** Proposals that failed validation (logged, never run). */
  rejected: string[]
}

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

/** Turns the model's raw output into a validated decision. Never throws. */
export function parseVoiceDecision(raw: string, bands: readonly PriceBand[], menu: AgentMenu = EMPTY_MENU): VoiceDecision {
  const decision: VoiceDecision = { say: '', actions: [], rejected: [] }
  const json = extractJson(raw)
  if (json === null) {
    const text = raw.trim()
    // Text that looks like broken JSON is never spoken aloud.
    if (text && !text.includes('{') && !text.includes('}')) decision.say = text.slice(0, MAX_SAY)
    else decision.rejected.push('the reply could not be read')
    return decision
  }
  const obj = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>
  decision.say = str(obj.say ?? obj.reply, MAX_SAY)

  const all = Array.isArray(obj.actions) ? obj.actions : []
  if (all.length > MAX_ACTIONS) decision.rejected.push(`too many actions: ${all.length - MAX_ACTIONS} ignored`)
  for (const item of all.slice(0, MAX_ACTIONS)) {
    const a = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
    if (a.type === 'customer_offer') {
      const band = matchByName([...bands], a.service)
      const amount = typeof a.amount === 'number' ? a.amount : Number(String(a.amount ?? '').replace(/[^0-9.]/g, ''))
      if (!band) decision.rejected.push(`customer_offer: "${str(a.service, 40)}" is not on the price list`)
      else if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) decision.rejected.push('customer_offer: not a usable amount')
      else decision.actions.push({ type: 'customer_offer', service: band.name, amountMinor: Math.round(amount * 100) })
    } else if (a.type === 'accept_quote') {
      const band = matchByName([...bands], a.service)
      if (band) decision.actions.push({ type: 'accept_quote', service: band.name })
      else decision.rejected.push(`accept_quote: "${str(a.service, 40)}" is not on the price list`)
    } else if (a.type === 'add_note') {
      const text = str(a.text, MAX_NOTE)
      if (text) decision.actions.push({ type: 'add_note', text })
      else decision.rejected.push('add_note: empty note')
    } else if (a.type === 'tag_contact') {
      const tag = matchByName(menu.tags, a.tag)
      if (tag) decision.actions.push({ type: 'tag_contact', tag: tag.name })
      else decision.rejected.push(`tag_contact: "${str(a.tag, 40)}" is not a tag you may use`)
    } else if (a.type === 'move_deal') {
      const stage = matchByName(menu.stages, a.stage)
      if (stage) decision.actions.push({ type: 'move_deal', stage: stage.name })
      else decision.rejected.push(`move_deal: "${str(a.stage, 40)}" is not a stage you may use`)
    } else if (a.type === 'handoff') {
      decision.actions.push({ type: 'handoff', reason: str(a.reason, MAX_REASON) || 'The AI asked for a person to take over.' })
    } else if (a.type === 'opt_out') {
      decision.actions.push({ type: 'opt_out' })
    } else if (a.type === 'end_call') {
      decision.actions.push({ type: 'end_call' })
    } else {
      decision.rejected.push(`unknown action "${str(a.type, 40)}"`)
    }
  }
  return decision
}

// ---------- applying a decision ----------

export interface TurnOutcome {
  speak: string
  hangup: boolean
  state: CallState
  /** Lines for the owner's action log. */
  log: string[]
}

/** "16,500 rupees": the form the price guard recognises and text-to-speech reads well. */
export function rupeesSpoken(minor: number): string {
  return `${Math.round(minor / 100).toLocaleString('en-IN')} rupees`
}

function currentAsk(band: PriceBand, state: CallState): number {
  return askAtRound(band, state.rounds[key(band.name)] ?? 0)
}

/** Every amount (whole rupees) the AI may say right now. */
function allowedRupees(bands: readonly PriceBand[], state: CallState): Set<number> {
  const set = new Set<number>()
  for (const b of bands) {
    set.add(Math.round(b.maxMinor / 100))
    if (b.listMinor !== undefined) set.add(Math.round(b.listMinor / 100))
    set.add(Math.round(currentAsk(b, state) / 100))
  }
  for (const q of Object.values(state.quotes)) set.add(Math.round(q / 100))
  return set
}

/** Replaces a spoken line that states a price it must not. */
function guardSpeech(speak: string, bands: readonly PriceBand[], state: CallState): { text: string; held: string | null } {
  const stated = extractAmounts(speak)
  if (stated.length === 0) return { text: speak, held: null }
  const allowed = allowedRupees(bands, state)
  const unlisted = stated.filter((n) => !allowed.has(n))
  if (unlisted.length > 0) {
    return { text: LINES.unsure, held: `Line held back: it quoted ${unlisted.map((n) => `Rs ${n.toLocaleString('en-IN')}`).join(', ')}, which is not a price it may state now` }
  }
  const breach = findFloorBreach(speak, bands, stated.map((n) => n * 100))
  if (breach) return { text: LINES.unsure, held: `Line held back: a price for ${breach.item} below the minimum` }
  return { text: speak, held: null }
}

export function applyDecision(decision: VoiceDecision, previous: CallState, bands: readonly PriceBand[]): TurnOutcome {
  const state: CallState = {
    rounds: { ...previous.rounds },
    quotes: { ...previous.quotes },
    notes: [...previous.notes],
    tags: [...previous.tags],
    stage: previous.stage,
    handedOver: previous.handedOver,
    optedOut: previous.optedOut,
    turns: previous.turns + 1,
  }
  const log: string[] = decision.rejected.map((r) => `Ignored: ${r}`)
  let override: string | null = null
  let hangup = false
  let offerDone = false

  for (const a of decision.actions) {
    if (a.type === 'opt_out') {
      state.optedOut = true
      log.push('The person asked not to be called again')
      return { speak: LINES.optOut, hangup: true, state, log }
    }
    if (a.type === 'handoff') {
      state.handedOver = a.reason
      log.push(`Handed over: ${a.reason}`)
      return { speak: LINES.handoff, hangup: true, state, log }
    }
    if (a.type === 'add_note') {
      if (state.notes.length < MAX_NOTES) state.notes.push(a.text)
      continue
    }
    if (a.type === 'end_call') {
      hangup = true
      continue
    }
    if (a.type === 'tag_contact') {
      if (!state.tags.includes(a.tag) && state.tags.length < MAX_TAGS) {
        state.tags.push(a.tag)
        log.push(`Tag chosen: ${a.tag}`)
      }
      continue
    }
    if (a.type === 'move_deal') {
      state.stage = a.stage
      log.push(`Deal stage chosen: ${a.stage}`)
      continue
    }
    const band = bands.find((b) => key(b.name) === key(a.service))
    if (!band) continue
    const k = key(band.name)
    if (a.type === 'customer_offer' && !offerDone) {
      offerDone = true
      const result = evaluateOffer(band, a.amountMinor, state.rounds[k] ?? 0)
      if (result.kind === 'accept') {
        state.quotes[k] = result.priceMinor
        log.push(`Agreed ${band.name} at ${rupeesSpoken(result.priceMinor)}`)
        override = `Wonderful, ${band.name} at ${rupeesSpoken(result.priceMinor)} it is. I will have the team confirm the booking and message you the details. Is there anything else I can help with?`
      } else if (result.kind === 'counter') {
        state.rounds[k] = result.round
        log.push(`Counter-offered ${band.name} at ${rupeesSpoken(result.priceMinor)}`)
        override = `The best I can do for ${band.name} is ${rupeesSpoken(result.priceMinor)}. Would that work for you?`
      } else {
        state.handedOver = result.reason
        log.push(`Handed over: ${result.reason}`)
        return { speak: LINES.handoff, hangup: true, state, log }
      }
    } else if (a.type === 'accept_quote' && !offerDone) {
      state.quotes[k] = currentAsk(band, state)
      log.push(`Quote agreed: ${band.name} at ${rupeesSpoken(state.quotes[k] ?? 0)}`)
    }
  }

  let speak = override ?? decision.say
  if (!speak) speak = hangup ? LINES.closing : LINES.repeat
  const guarded = guardSpeech(speak, bands, state)
  if (guarded.held) log.push(guarded.held)
  speak = guarded.text

  if (state.turns >= MAX_TURNS && !hangup) {
    hangup = true
    speak = LINES.closing
    log.push('Call reached its turn limit and was wrapped up')
  }
  return { speak, hangup, state, log }
}

// ---------- prompt ----------

/** The rules appended to the owner's business context and knowledge base. Never carries a minimum price. */
export function buildCallRules(a: {
  business: string
  service: string
  listing: readonly PriceListing[]
  bands: readonly PriceBand[]
  state: CallState
  menu?: AgentMenu
}): string {
  const priceLines = a.listing.length
    ? a.listing.map((i) => {
        const band = a.bands.find((b) => key(b.name) === key(i.name))
        const now = band ? currentAsk(band, a.state) : (i.offerMinor ?? i.maxMinor)
        const details = i.details.trim() ? ` (${i.details.trim()})` : ''
        const offer = i.offerMinor != null ? `, on offer now at ${rupeesSpoken(i.offerMinor)}` : ''
        const from = i.startsFrom ? '; this is a STARTING price, so always say "starting from" and that the final price can be higher' : ''
        return `- ${i.name}${details}: list price ${rupeesSpoken(i.maxMinor)}${offer}; the price you may quote right now is ${rupeesSpoken(now)}${from}`
      })
    : ['- (no prices are set: do not state any price, say the team will confirm it)']
  const menu = a.menu ?? EMPTY_MENU
  const names = (items: readonly { name: string }[]) => items.map((i) => `"${i.name}"`).join(', ')
  return [
    '',
    `You are the AI assistant of ${a.business}, on a live PHONE CALL with a person who left their number asking for information${a.service ? ` about ${a.service}` : ''}.`,
    'You have already said you are an AI and why you are calling. Your job is to give exact, honest information, qualify what they need, and agree a fair quote.',
    'Speak in 1 to 3 short sentences, conversational, no lists, links or emoji. Ask at most one question at a time.',
    'Use only the business context and knowledge above. If you do not know something, say the team will confirm it. Never invent facts, offers or deadlines.',
    '',
    'PRICES. These are the only numbers you may say:',
    ...priceLines,
    'Say amounts like "16,500 rupees". Never say any other price, never offer a discount yourself, never mention a minimum or a floor.',
    '',
    'Reply with ONLY one JSON object, no prose, no markdown:',
    '{"say": "<what to say aloud>", "actions": [ ... ]}',
    'Allowed actions (use none when none apply):',
    '- {"type":"customer_offer","service":"<name from the list>","amount":<rupees>}  when the caller states a price they want to pay',
    '- {"type":"accept_quote","service":"<name from the list>"}  when the caller agrees to the price you just quoted',
    '- {"type":"add_note","text":"<short fact worth saving, such as their car or timing>"}',
    '- {"type":"handoff","reason":"<why>"}  for complaints, refunds, damage, anything you are unsure about, or when they want a person',
    ...(menu.tags.length > 0 ? [`- {"type":"tag_contact","tag":"<exactly one of: ${names(menu.tags)}>"}  only when what the caller said clearly fits that tag`] : []),
    ...(menu.stages.length > 0 ? [`- {"type":"move_deal","stage":"<exactly one of: ${names(menu.stages)}>"}  only when the call has clearly reached that stage, for example they agree to come in`] : []),
    '- {"type":"opt_out"}  when they ask not to be called again',
    '- {"type":"end_call"}  when the conversation is finished',
  ].join('\n')
}

export async function computeTurn(a: {
  generate: (system: string, messages: ChatMessage[]) => Promise<string>
  baseSystem: string
  business: string
  service: string
  listing: readonly PriceListing[]
  bands: readonly PriceBand[]
  state: CallState
  transcript: readonly ChatMessage[]
  callerSpeech: string
  menu?: AgentMenu
}): Promise<TurnOutcome> {
  // An opt-out is honoured before the model sees the words, so it never depends on the model noticing.
  if (wantsNoCall(a.callerSpeech)) {
    return {
      speak: LINES.optOut,
      hangup: true,
      state: { ...a.state, optedOut: true, turns: a.state.turns + 1 },
      log: ['The person asked not to be called again'],
    }
  }
  if (a.state.turns >= MAX_TURNS) {
    return { speak: LINES.closing, hangup: true, state: { ...a.state, turns: a.state.turns + 1 }, log: ['Call reached its turn limit and was wrapped up'] }
  }
  const system = a.baseSystem + buildCallRules(a)
  const messages: ChatMessage[] = [...a.transcript, { role: 'user', content: a.callerSpeech }]
  let raw: string
  try {
    raw = await a.generate(system, messages)
  } catch (err) {
    console.error('[callbacks] voice turn failed:', err instanceof Error ? err.message : err)
    const reason = 'The AI could not answer, so a person should follow up.'
    return { speak: LINES.handoff, hangup: true, state: { ...a.state, handedOver: reason, turns: a.state.turns + 1 }, log: [reason] }
  }
  return applyDecision(parseVoiceDecision(raw, a.bands, a.menu ?? EMPTY_MENU), a.state, a.bands)
}
