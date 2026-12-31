import { describe, expect, it } from 'vitest'
import { bookingRefused, parseDecision } from './decision'
import { EMPTY_MENU } from './menu'
import { buildInstagramPrompt, handoffSummary, toChatMessages } from '@/lib/instagram/ai-prompt'

describe('parseDecision', () => {
  it('reads a reply, even with code fences or text around the JSON', () => {
    expect(parseDecision('{"reply":"Hi! What car do you have?","actions":[]}')).toMatchObject({ reply: 'Hi! What car do you have?', handoff: false, actions: [] })
    expect(parseDecision('```json\n{"reply":"Sure","actions":[]}\n```').reply).toBe('Sure')
    expect(parseDecision('Here you go: {"reply":"Sure","actions":[]} done').reply).toBe('Sure')
  })

  it('runs only validated actions', () => {
    const d = parseDecision(JSON.stringify({
      reply: 'Thanks!',
      actions: [
        { type: 'capture_phone', phone: '98765 43210' },
        { type: 'add_note', text: 'Creta, wants ceramic coating' },
      ],
    }))
    expect(d.actions).toEqual([
      { type: 'capture_phone', phone: '919876543210' },
      { type: 'add_note', text: 'Creta, wants ceramic coating' },
    ])
    expect(d.rejected).toEqual([])
  })

  it('rejects a bad phone number, empty notes and and unknown actions, and keeps the valid ones', () => {
    const d = parseDecision(JSON.stringify({
      reply: 'ok',
      actions: [
        { type: 'capture_phone', phone: 'call me maybe' },
        { type: 'add_note', text: '   ' },
        { type: 'refund_customer', amount: 5000 },
        { type: 'add_note', text: 'a valid note is kept' },
      ],
    }))
    expect(d.actions).toEqual([{ type: 'add_note', text: 'a valid note is kept' }])
    expect(d.rejected).toEqual([
      'capture_phone: not a valid phone number',
      'add_note: empty note',
      'unknown action: refund_customer',
    ])
    expect(d.reply).toBe('ok')
  })

  it('hands over on the marker, an explicit handoff, or nothing to say', () => {
    expect(parseDecision('[[HANDOFF]]')).toMatchObject({ handoff: true, reply: '' })
    const h = parseDecision('{"reply":"I will check","actions":[{"type":"handoff","reason":"Customer is upset"}]}')
    expect(h).toMatchObject({ handoff: true, reply: '', actions: [{ type: 'handoff', reason: 'Customer is upset' }] })
    expect(parseDecision('{"reply":"","actions":[]}').handoff).toBe(true)
    expect(parseDecision('{"handoff":true,"reply":"x"}')).toMatchObject({ handoff: true, reply: '' })
  })

  it('reads JSON whose reply has real line breaks or tabs in it, actions included', () => {
    const d = parseDecision('{\n "reply": "Thank you!\nGap closure starts from ₹1,599.\r\n\tWhich \\"day\\" suits you?",\n "actions": [{"type":"capture_phone","phone":"98765 43210"}]\n}')
    expect(d).toMatchObject({ handoff: false, unreadable: false, actions: [{ type: 'capture_phone', phone: '919876543210' }] })
    expect(d.reply).toBe('Thank you!\nGap closure starts from ₹1,599.\r\n\tWhich "day" suits you?')
  })

  it('accepts a refusal only as soft or hard', () => {
    const d = parseDecision(JSON.stringify({ reply: 'No problem!', actions: [{ type: 'mark_refusal', level: 'soft' }, { type: 'mark_refusal', level: 'maybe' }] }))
    expect(d.actions).toEqual([{ type: 'mark_refusal', level: 'soft' }])
    expect(d.rejected).toEqual(['mark_refusal: level must be soft or hard'])
  })

  it('marks a reply it cannot read, but not a real hand-over', () => {
    expect(parseDecision('{"reply": "oops')).toMatchObject({ handoff: true, unreadable: true })
    expect(parseDecision('[[HANDOFF]]')).toMatchObject({ handoff: true, unreadable: false })
    expect(parseDecision('{"reply":"","actions":[{"type":"handoff","reason":"upset"}]}').unreadable).toBe(false)
  })

  it('accepts a plain-text reply but never sends broken JSON to a customer', () => {
    expect(parseDecision('Sure, we open at 9.')).toMatchObject({ reply: 'Sure, we open at 9.', handoff: false })
    expect(parseDecision('{"reply": "oops')).toMatchObject({ handoff: true, reply: '' })
    expect(parseDecision('')).toMatchObject({ handoff: true })
  })

  it('limits the reply and note length', () => {
    const d = parseDecision(JSON.stringify({ reply: 'x'.repeat(5000), actions: [{ type: 'add_note', text: 'n'.repeat(500) }] }))
    expect(d.reply).toHaveLength(1000)
    expect(d.actions[0]).toMatchObject({ type: 'add_note' })
    expect((d.actions[0] as { text: string }).text).toHaveLength(200)
  })
})

describe('AI prompt', () => {
  it('includes the goal, the owner rules, the output contract and the phone invitation', () => {
    const p = buildInstagramPrompt({ userPrompt: 'We are Shine Studio.', knowledge: ['Ceramic coating: Rs 18000'], askPhone: true, goal: 'book a detailing appointment', guardrails: 'Never quote a discount.' })
    expect(p).toContain('We are Shine Studio.')
    expect(p).toContain('Ceramic coating: Rs 18000')
    expect(p).toContain('book a detailing appointment')
    expect(p).toContain('Never quote a discount.')
    expect(p).toContain('ONE JSON object')
    expect(p).toContain('capture_phone')
    expect(p).toContain('WhatsApp phone number')
    expect(p).toContain('Instagram direct messages')
  })
  it('leaves out the phone invitation when switched off', () => {
    expect(buildInstagramPrompt({ userPrompt: null, knowledge: [], askPhone: false })).not.toContain('WhatsApp phone number')
  })
})

describe('toChatMessages', () => {
  it('maps directions to roles, merges same-side turns, drops public-reply notes and leading assistant turns', () => {
    const out = toChatMessages([
      { direction: 'out', content: 'Welcome!' },
      { direction: 'in', content: 'hi' },
      { direction: 'in', content: 'price?' },
      { direction: 'out', content: '↩ Public reply: Sent!' },
      { direction: 'out', content: 'Rs 499' },
      { direction: 'in', content: '  ' },
    ])
    expect(out).toEqual([{ role: 'user', content: 'hi\nprice?' }, { role: 'assistant', content: 'Rs 499' }])
  })
  it('summarises a handoff for the team', () => {
    expect(handoffSummary('I want a refund')).toContain('I want a refund')
    expect(handoffSummary(null)).toBe('The AI handed this chat to a person.')
  })
})

describe('parseDecision with CRM actions', () => {
  const menu = {
    tags: [{ id: 't1', name: 'Hot lead' }],
    stages: [{ id: 's1', name: 'Qualified', pipelineId: 'p1' }],
  }
  it('resolves names from the menu to the owner-approved items', () => {
    const d = parseDecision(JSON.stringify({ reply: 'ok', actions: [{ type: 'tag_contact', tag: ' hot  LEAD ' }, { type: 'move_deal', stage: 'qualified' }] }), menu)
    expect(d.actions).toEqual([
      { type: 'tag_contact', tag: menu.tags[0] },
      { type: 'move_deal', stage: menu.stages[0] },
    ])
  })
  it('rejects names that are not on the menu, ids the model invents, and everything when the menu is empty', () => {
    const raw = JSON.stringify({ reply: 'ok', actions: [{ type: 'tag_contact', tag: 'VIP' }, { type: 'move_deal', stage: 's1' }, { type: 'tag_contact', tag: 't1' }] })
    expect(parseDecision(raw, menu).actions).toEqual([])
    expect(parseDecision(raw, menu).rejected).toHaveLength(3)
    const none = parseDecision(JSON.stringify({ reply: 'ok', actions: [{ type: 'tag_contact', tag: 'Hot lead' }] }))
    expect(none.actions).toEqual([])
    expect(none.rejected).toHaveLength(1)
  })
})

describe('parseDecision action cap', () => {
  it('keeps the usual four actions of one reply (phone, note, tag, move)', () => {
    const menu = { tags: [{ id: 't1', name: 'Hot lead' }], stages: [{ id: 's1', name: 'Qualified', pipelineId: 'p1' }] }
    const d = parseDecision(JSON.stringify({ reply: 'ok', actions: [
      { type: 'capture_phone', phone: '9876543210' },
      { type: 'add_note', text: 'Creta' },
      { type: 'tag_contact', tag: 'Hot lead' },
      { type: 'move_deal', stage: 'Qualified' },
    ] }), menu)
    expect(d.actions.map((a) => a.type)).toEqual(['capture_phone', 'add_note', 'tag_contact', 'move_deal'])
    expect(d.rejected).toEqual([])
  })
  it('logs, rather than silently drops, anything beyond the cap', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ type: 'add_note', text: `n${i}` }))
    const d = parseDecision(JSON.stringify({ reply: 'ok', actions: many }))
    expect(d.actions).toHaveLength(6)
    expect(d.rejected).toEqual(['too many actions: 2 ignored'])
  })
})

describe('book_appointment', () => {
  const slots = [
    { startsAt: new Date('2026-12-12T05:30:00Z'), endsAt: new Date('2026-12-12T06:30:00Z') },
    { startsAt: new Date('2026-12-12T06:30:00Z'), endsAt: new Date('2026-12-12T07:30:00Z') },
  ]
  const raw = (actions: unknown[]) => JSON.stringify({ reply: 'Booked!', actions })

  it('accepts a time that is exactly one of the free slots', () => {
    const d = parseDecision(raw([{ type: 'book_appointment', slot: '2026-12-12T05:30:00Z', service: 'PPF' }]), EMPTY_MENU, [], { slots, timeZone: 'Asia/Kolkata' })
    expect(d.actions).toEqual([{ type: 'book_appointment', slot: slots[0], service: 'PPF' }])
    expect(d.rejected).toEqual([])
  })

  it.each(['2026-12-12 11:00', '2026-12-12T11:00', '2026-12-12T11:00:00'])('reads %s as the business wall clock', (slot) => {
    const d = parseDecision(raw([{ type: 'book_appointment', slot, service: 'PPF' }]), EMPTY_MENU, [], { slots, timeZone: 'Asia/Kolkata' })
    expect(d.actions).toEqual([{ type: 'book_appointment', slot: slots[0], service: 'PPF' }])
    expect(bookingRefused(d)).toBe(false)
  })

  it('rejects a time that is not free, in the wrong format, or invented', () => {
    for (const slot of ['2026-12-12T05:45:00Z', 'tomorrow 11am', '', null, 42]) {
      const d = parseDecision(raw([{ type: 'book_appointment', slot, service: 'PPF' }]), EMPTY_MENU, [], { slots, timeZone: 'Asia/Kolkata' })
      expect(d.actions.some((a) => a.type === 'book_appointment')).toBe(false)
      expect(d.rejected.join()).toContain('book_appointment: that time is not available')
      expect(bookingRefused(d)).toBe(true)
    }
  })

  it('rejects booking when it is not set up', () => {
    const d = parseDecision(raw([{ type: 'book_appointment', slot: '2026-12-12T05:30:00Z', service: 'PPF' }]))
    expect(d.actions.some((a) => a.type === 'book_appointment')).toBe(false)
    expect(d.rejected.join()).toContain('booking is not set up')
  })

  it('allows only one booking per message and trims the service', () => {
    const d = parseDecision(
      raw([
        { type: 'book_appointment', slot: '2026-12-12T05:30:00Z', service: 'x'.repeat(200) },
        { type: 'book_appointment', slot: '2026-12-12T06:30:00Z', service: 'PPF' },
      ]),
      EMPTY_MENU, [], { slots, timeZone: 'Asia/Kolkata' },
    )
    const bookings = d.actions.filter((a) => a.type === 'book_appointment')
    expect(bookings).toHaveLength(1)
    expect(bookings[0]).toMatchObject({ service: 'x'.repeat(80) })
    expect(d.rejected.join()).toContain('only one booking per message')
  })
})
