import { describe, expect, it } from 'vitest'
import { parseNewRecipient, parseRecipientInput } from './input'

describe('parseNewRecipient', () => {
  it('reads a number with all alerts on by default', () => {
    expect(parseNewRecipient({ name: '  Dr.  Shirisha ', phone: '+91 98765 43210' })).toEqual({
      ok: true,
      value: { name: 'Dr. Shirisha', phone: '919876543210', events: ['new_lead', 'needs_reply', 'booking', 'daily_summary'], enabled: true },
    })
  })
  it('keeps the picked alerts in a fixed order without repeats', () => {
    const r = parseNewRecipient({ phone: '+919876543210', events: ['daily_summary', 'new_lead', 'new_lead'] })
    expect(r.ok && r.value.events).toEqual(['new_lead', 'daily_summary'])
  })
  it.each([
    [{ phone: '12345' }, 'phone'],
    [{ phone: '+919876543210', events: ['everything'] }, 'events'],
    [{ phone: '+919876543210', name: 'x'.repeat(61) }, 'name'],
    [null, 'invalid'],
  ])('refuses %j', (raw, error) => {
    expect(parseNewRecipient(raw)).toEqual({ ok: false, error })
  })
})

describe('parseRecipientInput (edit)', () => {
  it('changes only what was sent', () => {
    expect(parseRecipientInput({ enabled: false }, true)).toEqual({ ok: true, value: { enabled: false } })
  })
  it('refuses an empty edit', () => {
    expect(parseRecipientInput({}, true)).toEqual({ ok: false, error: 'invalid' })
  })
})
