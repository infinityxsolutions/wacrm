import { describe, expect, it, vi } from 'vitest'
import type { PriceBand } from '@/lib/pricing/negotiate'
import {
  applyDecision,
  buildCallRules,
  computeTurn,
  EMPTY_CALL_STATE,
  MAX_TURNS,
  parseCallState,
  parseVoiceDecision,
  rupeesSpoken,
  type CallState,
} from './voice-agent'
import { LINES } from './script'
import type { AgentMenu } from '@/lib/agent/menu'

const MENU: AgentMenu = {
  tags: [{ id: 'tag-hot', name: 'Hot lead' }, { id: 'tag-ppf', name: 'Wants PPF' }],
  stages: [{ id: 'st-quoted', name: 'Quoted', pipelineId: 'pipe-1' }],
}

// Ceramic: list Rs 18,000, minimum Rs 15,000 -> asks 18,000 / 17,000 / 16,000 / 15,000.
const BANDS: PriceBand[] = [
  { name: 'Ceramic coating', maxMinor: 18_000_00, minMinor: 15_000_00 },
  { name: 'Interior detailing', maxMinor: 3_000_00, minMinor: 2_500_00 },
]
const LISTING = BANDS.map((b) => ({ name: b.name, details: '', maxMinor: b.maxMinor }))
const state = (over: Partial<CallState> = {}): CallState => ({ ...EMPTY_CALL_STATE, rounds: {}, quotes: {}, notes: [], ...over })
const json = (o: unknown) => JSON.stringify(o)

describe('parseCallState', () => {
  it('reads a saved state', () => {
    const s = parseCallState({ rounds: { a: 2 }, quotes: { a: 1700000 }, notes: ['x'], handedOver: 'why', optedOut: true, turns: 3 })
    expect(s).toEqual({ rounds: { a: 2 }, quotes: { a: 1700000 }, notes: ['x'], handedOver: 'why', optedOut: true, turns: 3, tags: [], stage: null })
  })
  it.each([[null], [undefined], ['x'], [[]], [{ rounds: 'bad', quotes: [], notes: 5, turns: -1 }]])('falls back to empty for %j', (raw) => {
    const s = parseCallState(raw)
    expect(s.rounds).toEqual({})
    expect(s.quotes).toEqual({})
    expect(s.notes).toEqual([])
    expect(s.turns).toBe(0)
    expect(s.optedOut).toBe(false)
  })
  it('drops non-numeric map values', () => {
    expect(parseCallState({ rounds: { a: 'x', b: 1, c: -1 } }).rounds).toEqual({ b: 1 })
  })
})

describe('parseVoiceDecision', () => {
  it('parses what to say and valid actions', () => {
    const d = parseVoiceDecision(
      json({ say: 'Sure.', actions: [{ type: 'customer_offer', service: 'ceramic COATING', amount: 16000 }, { type: 'add_note', text: 'Has a Creta' }, { type: 'end_call' }] }),
      BANDS,
    )
    expect(d.say).toBe('Sure.')
    expect(d.actions).toEqual([
      { type: 'customer_offer', service: 'Ceramic coating', amountMinor: 16_000_00 },
      { type: 'add_note', text: 'Has a Creta' },
      { type: 'end_call' },
    ])
    expect(d.rejected).toEqual([])
  })
  it('accepts the amount as text with commas', () => {
    const d = parseVoiceDecision(json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 'Rs 16,500' }] }), BANDS)
    expect(d.actions).toEqual([{ type: 'customer_offer', service: 'Ceramic coating', amountMinor: 16_500_00 }])
  })
  it('rejects a service that is not on the list, bad amounts and unknown actions', () => {
    const d = parseVoiceDecision(
      json({
        say: 'x',
        actions: [
          { type: 'customer_offer', service: 'Teleportation', amount: 100 },
          { type: 'customer_offer', service: 'Ceramic coating', amount: -5 },
          { type: 'customer_offer', service: 'Ceramic coating', amount: 'free' },
          { type: 'accept_quote', service: 'Nope' },
          { type: 'delete_everything' },
          { type: 'add_note', text: '   ' },
        ],
      }),
      BANDS,
    )
    expect(d.actions).toEqual([])
    expect(d.rejected).toHaveLength(6)
  })
  it('caps the number of actions and says so', () => {
    const many = Array.from({ length: 8 }, () => ({ type: 'end_call' }))
    const d = parseVoiceDecision(json({ say: 'x', actions: many }), BANDS)
    expect(d.actions).toHaveLength(5)
    expect(d.rejected.join(' ')).toContain('3 ignored')
  })
  it('speaks plain text but never broken JSON', () => {
    expect(parseVoiceDecision('Happy to help.', BANDS).say).toBe('Happy to help.')
    const broken = parseVoiceDecision('{"say": "oops', BANDS)
    expect(broken.say).toBe('')
    expect(broken.rejected).toHaveLength(1)
  })
  it('limits how long a line may be', () => {
    expect(parseVoiceDecision(json({ say: 'a'.repeat(900) }), BANDS).say).toHaveLength(400)
  })
})

describe('applyDecision: negotiation', () => {
  it('accepts an offer at the current ask', () => {
    const d = parseVoiceDecision(json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 18000 }] }), BANDS)
    const out = applyDecision(d, state(), BANDS)
    expect(out.state.quotes['ceramic coating']).toBe(18_000_00)
    expect(out.speak).toContain('18,000 rupees')
    expect(out.hangup).toBe(false)
  })
  it('counters a lower offer with the next rung and remembers it', () => {
    const d = parseVoiceDecision(json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 14000 }] }), BANDS)
    const out = applyDecision(d, state(), BANDS)
    expect(out.speak).toContain('17,000 rupees')
    expect(out.state.rounds['ceramic coating']).toBe(1)
    expect(out.state.quotes).toEqual({})
  })
  it('walks down the ladder but never below the minimum, then hands over', () => {
    const offer = parseVoiceDecision(json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 10000 }] }), BANDS)
    let s = state()
    const spoken: string[] = []
    let last = applyDecision(offer, s, BANDS)
    for (let i = 0; i < 5 && !last.hangup; i++) {
      spoken.push(last.speak)
      s = last.state
      last = applyDecision(offer, s, BANDS)
    }
    expect(spoken.join(' ')).toContain('17,000 rupees')
    expect(spoken.join(' ')).toContain('16,000 rupees')
    expect(spoken.join(' ')).toContain('15,000 rupees')
    expect(spoken.join(' ')).not.toMatch(/14,\d{3}|1[0-4],000/)
    expect(last.hangup).toBe(true)
    expect(last.speak).toBe(LINES.handoff)
    expect(last.state.handedOver).toContain('below the minimum')
  })
  it('accepts an offer between the current ask and the next rung at the offered price', () => {
    const d = parseVoiceDecision(json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 17200 }] }), BANDS)
    const out = applyDecision(d, state(), BANDS)
    expect(out.state.quotes['ceramic coating']).toBe(17_200_00)
  })
  it('accept_quote records the price the AI is currently allowed to ask, not a number from the model', () => {
    const d = parseVoiceDecision(json({ say: 'Great, 12,000 rupees it is.', actions: [{ type: 'accept_quote', service: 'Ceramic coating' }] }), BANDS)
    const out = applyDecision(d, state({ rounds: { 'ceramic coating': 1 } }), BANDS)
    expect(out.state.quotes['ceramic coating']).toBe(17_000_00)
    expect(out.speak).toBe(LINES.unsure)
  })
  it('only the first offer in a turn is judged', () => {
    const d = parseVoiceDecision(
      json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 14000 }, { type: 'customer_offer', service: 'Interior detailing', amount: 3000 }] }),
      BANDS,
    )
    const out = applyDecision(d, state(), BANDS)
    expect(out.state.quotes).toEqual({})
    expect(out.state.rounds).toEqual({ 'ceramic coating': 1 })
  })
})

describe('applyDecision: the price guard on what is spoken', () => {
  const say = (s: string, st = state()) => applyDecision(parseVoiceDecision(json({ say: s }), BANDS), st, BANDS)
  it('lets the list price through', () => {
    expect(say('Ceramic coating is 18,000 rupees.').speak).toBe('Ceramic coating is 18,000 rupees.')
  })
  it('lets the current ask through after a concession', () => {
    const st = state({ rounds: { 'ceramic coating': 2 } })
    expect(say('I can do 16,000 rupees.', st).speak).toBe('I can do 16,000 rupees.')
  })
  it('holds a price the AI invented', () => {
    const out = say('Ceramic coating is 9,999 rupees today.')
    expect(out.speak).toBe(LINES.unsure)
    expect(out.log.join(' ')).toContain('9,999')
  })
  it('holds a rung the AI has not reached yet', () => {
    expect(say('I can do 16,000 rupees.').speak).toBe(LINES.unsure)
  })
  it('holds a price below the minimum even if it were somehow allowed', () => {
    const rigged: PriceBand[] = [{ name: 'Ceramic coating', maxMinor: 18_000_00, minMinor: 15_000_00 }]
    const st = state({ quotes: { x: 12_000_00 } })
    const out = applyDecision(parseVoiceDecision(json({ say: 'Ceramic coating for 12,000 rupees.' }), rigged), st, rigged)
    expect(out.speak).toBe(LINES.unsure)
  })
  it('says nothing about price when there are no price items at all', () => {
    const out = applyDecision(parseVoiceDecision(json({ say: 'It is 5,000 rupees.' }), []), state(), [])
    expect(out.speak).toBe(LINES.unsure)
  })
})

describe('applyDecision: ending and handing over', () => {
  it('honours an opt-out', () => {
    const out = applyDecision(parseVoiceDecision(json({ say: 'ok', actions: [{ type: 'opt_out' }] }), BANDS), state(), BANDS)
    expect(out.state.optedOut).toBe(true)
    expect(out.hangup).toBe(true)
    expect(out.speak).toBe(LINES.optOut)
  })
  it('hands over with a reason', () => {
    const out = applyDecision(parseVoiceDecision(json({ say: 'x', actions: [{ type: 'handoff', reason: 'wants a refund' }] }), BANDS), state(), BANDS)
    expect(out.state.handedOver).toBe('wants a refund')
    expect(out.hangup).toBe(true)
    expect(out.speak).toBe(LINES.handoff)
  })
  it('end_call speaks the line then hangs up, with a closing line if there is none', () => {
    expect(applyDecision(parseVoiceDecision(json({ say: 'Thanks!', actions: [{ type: 'end_call' }] }), BANDS), state(), BANDS)).toMatchObject({ speak: 'Thanks!', hangup: true })
    expect(applyDecision(parseVoiceDecision(json({ say: '', actions: [{ type: 'end_call' }] }), BANDS), state(), BANDS).speak).toBe(LINES.closing)
  })
  it('asks again when there is nothing to say', () => {
    expect(applyDecision(parseVoiceDecision(json({ say: '' }), BANDS), state(), BANDS).speak).toBe(LINES.repeat)
  })
  it('keeps notes, capped', () => {
    let s = state()
    for (let i = 0; i < 14; i++) s = applyDecision(parseVoiceDecision(json({ say: 'x', actions: [{ type: 'add_note', text: `n${i}` }] }), BANDS), s, BANDS).state
    expect(s.notes).toHaveLength(10)
  })
  it('wraps up at the turn limit', () => {
    const out = applyDecision(parseVoiceDecision(json({ say: 'More?' }), BANDS), state({ turns: MAX_TURNS - 1 }), BANDS)
    expect(out.hangup).toBe(true)
    expect(out.speak).toBe(LINES.closing)
  })
  it('does not change the previous state object', () => {
    const before = state({ rounds: { a: 1 } })
    applyDecision(parseVoiceDecision(json({ say: 'x', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 14000 }] }), BANDS), before, BANDS)
    expect(before.rounds).toEqual({ a: 1 })
    expect(before.turns).toBe(0)
  })
})

describe('buildCallRules', () => {
  it('lists the price it may quote now and never the minimum', () => {
    const rules = buildCallRules({ business: 'Gloss Garage', service: 'ceramic coating', listing: LISTING, bands: BANDS, state: state({ rounds: { 'ceramic coating': 1 } }) })
    expect(rules).toContain('18,000 rupees')
    expect(rules).toContain('17,000 rupees')
    expect(rules).not.toContain('15,000')
    expect(rules).not.toContain('2,500')
    expect(rules).toContain('Gloss Garage')
  })
  it('tells the AI not to state any price when none are set', () => {
    expect(buildCallRules({ business: 'X', service: '', listing: [], bands: [], state: state() })).toContain('no prices are set')
  })
})

describe('computeTurn', () => {
  const args = (over: Partial<Parameters<typeof computeTurn>[0]> = {}): Parameters<typeof computeTurn>[0] => ({
    generate: vi.fn(async () => json({ say: 'Ceramic coating is 18,000 rupees. What car do you have?' })),
    baseSystem: 'You help Gloss Garage.',
    business: 'Gloss Garage',
    service: 'ceramic coating',
    listing: LISTING,
    bands: BANDS,
    state: state(),
    transcript: [{ role: 'assistant', content: 'Hello' }],
    callerSpeech: 'How much is ceramic coating?',
    ...over,
  })

  it('asks the model, applies the decision and counts the turn', async () => {
    const a = args()
    const out = await computeTurn(a)
    expect(out.speak).toContain('18,000 rupees')
    expect(out.state.turns).toBe(1)
    const [system, messages] = (a.generate as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { role: string; content: string }[]]
    expect(system).toContain('You help Gloss Garage.')
    expect(messages.at(-1)).toEqual({ role: 'user', content: 'How much is ceramic coating?' })
  })
  it('never puts the minimum price in what the model sees', async () => {
    const a = args()
    await computeTurn(a)
    const [system] = (a.generate as ReturnType<typeof vi.fn>).mock.calls[0] as [string]
    expect(system).not.toMatch(/15,000|2,500|1500000|250000/)
  })
  it('honours do-not-call without asking the model', async () => {
    const a = args({ callerSpeech: "Please don't call me again" })
    const out = await computeTurn(a)
    expect(a.generate).not.toHaveBeenCalled()
    expect(out.state.optedOut).toBe(true)
    expect(out.hangup).toBe(true)
    expect(out.speak).toBe(LINES.optOut)
  })
  it('hands over when the model fails', async () => {
    const out = await computeTurn(args({ generate: async () => { throw new Error('provider down') } }))
    expect(out.hangup).toBe(true)
    expect(out.state.handedOver).toContain('could not answer')
  })
  it('stops asking the model at the turn limit', async () => {
    const a = args({ state: state({ turns: MAX_TURNS }) })
    const out = await computeTurn(a)
    expect(a.generate).not.toHaveBeenCalled()
    expect(out.hangup).toBe(true)
  })
  it('judges the customer offer in code even when the model tries to concede', async () => {
    const a = args({
      callerSpeech: 'Can you do 14000?',
      generate: async () => json({ say: 'Sure, 14,000 rupees works!', actions: [{ type: 'customer_offer', service: 'Ceramic coating', amount: 14000 }] }),
    })
    const out = await computeTurn(a)
    expect(out.speak).toContain('17,000 rupees')
    expect(out.speak).not.toContain('14,000')
  })
})

describe('rupeesSpoken', () => {
  it('groups digits the Indian way', () => {
    expect(rupeesSpoken(18_000_00)).toBe('18,000 rupees')
    expect(rupeesSpoken(1_25_000_00)).toBe('1,25,000 rupees')
  })
})

describe('tags and deal stage on a call', () => {
  it('reads tags and a stage back from a saved state', () => {
    const s = parseCallState({ tags: ['Hot lead', 5, 'Wants PPF'], stage: 'Quoted' })
    expect(s.tags).toEqual(['Hot lead', 'Wants PPF'])
    expect(s.stage).toBe('Quoted')
  })
  it('accepts only names from the owner menu, in the menu spelling', () => {
    const d = parseVoiceDecision(json({ say: 'ok', actions: [{ type: 'tag_contact', tag: 'hot  LEAD' }, { type: 'move_deal', stage: 'quoted' }] }), BANDS, MENU)
    expect(d.actions).toEqual([{ type: 'tag_contact', tag: 'Hot lead' }, { type: 'move_deal', stage: 'Quoted' }])
    expect(d.rejected).toEqual([])
  })
  it('rejects a name that is not on the menu, and everything when the menu is empty', () => {
    const raw = json({ say: 'ok', actions: [{ type: 'tag_contact', tag: 'VIP' }, { type: 'move_deal', stage: 'Won' }] })
    const withMenu = parseVoiceDecision(raw, BANDS, MENU)
    expect(withMenu.actions).toEqual([])
    expect(withMenu.rejected).toHaveLength(2)
    const empty = parseVoiceDecision(json({ say: 'ok', actions: [{ type: 'tag_contact', tag: 'Hot lead' }] }), BANDS)
    expect(empty.actions).toEqual([])
    expect(empty.rejected).toHaveLength(1)
  })
  it('records the choice in the call state, once per tag and at most 5 tags', () => {
    const decision = { say: 'ok', actions: [{ type: 'tag_contact' as const, tag: 'Hot lead' }, { type: 'tag_contact' as const, tag: 'Hot lead' }, { type: 'move_deal' as const, stage: 'Quoted' }], rejected: [] }
    const out = applyDecision(decision, state(), BANDS)
    expect(out.state.tags).toEqual(['Hot lead'])
    expect(out.state.stage).toBe('Quoted')
    const many = applyDecision(
      { say: 'ok', actions: Array.from({ length: 8 }, (_, i) => ({ type: 'tag_contact' as const, tag: `T${i}` })), rejected: [] },
      state(),
      BANDS,
    )
    expect(many.state.tags).toHaveLength(5)
  })
  it('only mentions tags and stages in the rules when the owner allowed some', () => {
    const base = { business: 'Gloss Garage', service: '', listing: LISTING, bands: BANDS, state: state() }
    expect(buildCallRules(base)).not.toContain('tag_contact')
    const rules = buildCallRules({ ...base, menu: MENU })
    expect(rules).toContain('tag_contact')
    expect(rules).toContain('Hot lead')
    expect(rules).toContain('move_deal')
    expect(rules).toContain('Quoted')
  })
})
