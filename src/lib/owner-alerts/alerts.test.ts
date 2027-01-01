import { describe, expect, it } from 'vitest'
import {
  OWNER_ALERT_TEMPLATES,
  buildAlertParams,
  cleanParam,
  dedupeKey,
  displayPhone,
  isQuietLeadReturning,
  localDay,
  ownerAlertTemplatePayloads,
  parseOwnerPhone,
  summarizeNames,
  summaryDue,
} from './alerts'
import { extractVariableIndices, validateTemplatePayload } from '@/lib/whatsapp/template-validators'

describe('cleanParam', () => {
  it('folds line breaks, tabs and runs of spaces, which Meta refuses in a variable', () => {
    expect(cleanParam('Is it\npainful?\t\t   really')).toBe('Is it painful? really')
  })
  it('turns an empty value into a dash', () => {
    expect(cleanParam('   ')).toBe('-')
    expect(cleanParam(null)).toBe('-')
  })
  it('cuts long text with an ellipsis', () => {
    const out = cleanParam('a'.repeat(100), 10)
    expect(out).toHaveLength(10)
    expect(out.endsWith('…')).toBe(true)
  })
})

describe('displayPhone', () => {
  it('shows stored digits with a plus', () => {
    expect(displayPhone('919876543210')).toBe('+919876543210')
    expect(displayPhone(null)).toBe('not shared yet')
  })
})

describe('parseOwnerPhone', () => {
  it.each([
    ['+91 98765 43210', '919876543210'],
    ['+1 (415) 555-1212', '14155551212'],
    ['0091 98765 43210', '919876543210'],
    ['9876543210', '919876543210'],
  ])('reads %s', (raw, want) => {
    expect(parseOwnerPhone(raw)).toBe(want)
  })
  it.each(['', '12345', '4155551212', '+0123456789', 'abc', null])('refuses %s', (raw) => {
    expect(parseOwnerPhone(raw)).toBeNull()
  })
})

describe('dedupeKey', () => {
  it('is one per contact for a new lead, one per appointment for a booking', () => {
    expect(dedupeKey({ event: 'new_lead', contactId: 'c1', source: 'whatsapp' })).toBe('new_lead:c1')
    expect(
      dedupeKey({ event: 'booking', contactId: 'c1', appointmentId: 'a1', service: '', startsAt: new Date(), timezone: 'UTC' }),
    ).toBe('booking:a1')
  })
  it('keys a chat with no contact yet by its own reference', () => {
    expect(dedupeKey({ event: 'new_lead', contactId: '', source: 'messenger', refKey: 'messenger:conv-9' })).toBe('new_lead:messenger:conv-9')
  })
  it('separates each quiet spell and each handoff day', () => {
    const a = dedupeKey({ event: 'needs_reply', contactId: 'c1', reason: 'returned', occurrence: '2026-12-24T10:00:00Z' })
    const b = dedupeKey({ event: 'needs_reply', contactId: 'c1', reason: 'returned', occurrence: '2026-12-25T10:00:00Z' })
    expect(a).not.toBe(b)
  })
})

describe('buildAlertParams', () => {
  const ctx = { businessName: 'Dentix - The Dental Lounge', contactName: 'Fatima', contactPhone: '919876543210' }

  it('fills the new lead template in order, with the chat id for the button', () => {
    const p = buildAlertParams({ event: 'new_lead', contactId: 'c1', source: 'whatsapp_ad', askedAbout: 'Invisalign offer' }, ctx, 'conv-1')
    expect(p.body).toEqual(['Dentix - The Dental Lounge', 'Fatima', '+919876543210', 'Invisalign offer', 'WhatsApp ad'])
    expect(p.button).toBe('conv-1')
  })

  it('names the reason a lead needs a person', () => {
    const p = buildAlertParams(
      { event: 'needs_reply', contactId: 'c1', reason: 'handoff', lastMessage: 'Is it\npainful?', occurrence: 'x' },
      ctx,
      null,
    )
    expect(p.body[2]).toBe('the AI assistant handed the chat to your team')
    expect(p.body[3]).toBe('Is it painful?')
    expect(p.button).toBeUndefined()
  })

  it('shows a booking in the business time zone', () => {
    const p = buildAlertParams(
      {
        event: 'booking',
        contactId: 'c1',
        appointmentId: 'a1',
        service: 'Invisalign assessment',
        startsAt: new Date('2026-12-26T05:30:00Z'),
        timezone: 'Asia/Kolkata',
      },
      ctx,
      'conv-1',
    )
    expect(p.body[3]).toBe('Invisalign assessment')
    expect(p.body[4]).toMatch(/26 Dec/)
    expect(p.body[5]).toMatch(/^11:00 AM$/)
  })

  it('fills the summary with counts and a short list of names', () => {
    const p = buildAlertParams(
      { event: 'daily_summary', localDate: '2026-12-25', newLeads: 7, replied: 3, booked: 1, waiting: 4, newLeadNames: ['Manira', 'Laxmi'] },
      ctx,
    )
    expect(p.body).toEqual(['Dentix - The Dental Lounge', '25 Dec', '7', '3', '1', '4', 'Manira, Laxmi and 5 more'])
  })

  it('never leaves a variable empty', () => {
    const p = buildAlertParams({ event: 'new_lead', contactId: 'c1', source: 'website' }, { businessName: '' })
    expect(p.body.every((v) => v.trim().length > 0)).toBe(true)
  })
})

describe('summarizeNames', () => {
  it('says none on a day with no new leads', () => {
    expect(summarizeNames([], 0)).toBe('none')
  })
  it('lists everyone when there are few', () => {
    expect(summarizeNames(['A', 'B'], 2)).toBe('A, B')
  })
})

describe('time rules', () => {
  it('finds the local day and its start in India', () => {
    // 22:00 IST on Dec 25 is 16:30 UTC.
    const { localDate, dayStart, hour } = localDay(new Date('2026-12-25T16:30:00Z'), 'Asia/Kolkata')
    expect(localDate).toBe('2026-12-25')
    expect(hour).toBe(22)
    expect(dayStart.toISOString()).toBe('2026-12-24T18:30:00.000Z')
  })
  it('makes the summary due from 9 PM local time', () => {
    expect(summaryDue(new Date('2026-12-25T15:29:00Z'), 'Asia/Kolkata')).toBe(false) // 20:59 IST
    expect(summaryDue(new Date('2026-12-25T15:30:00Z'), 'Asia/Kolkata')).toBe(true) // 21:00 IST
  })
  it('falls back to India time for an unknown zone', () => {
    expect(localDay(new Date('2026-12-25T16:30:00Z'), 'Not/AZone').hour).toBe(22)
  })
  it('treats 12 hours of silence as a quiet lead returning', () => {
    const now = new Date('2026-12-25T12:00:00Z')
    expect(isQuietLeadReturning('2026-12-25T00:00:00Z', now)).toBe(true)
    expect(isQuietLeadReturning('2026-12-25T00:00:01Z', now)).toBe(false)
    expect(isQuietLeadReturning(null, now)).toBe(false)
  })
})

describe('ownerAlertTemplatePayloads', () => {
  const payloads = ownerAlertTemplatePayloads('https://growthxai.example.com/')

  it('defines one utility template per alert', () => {
    expect(payloads.map((p) => p.name).sort()).toEqual([...Object.values(OWNER_ALERT_TEMPLATES), 'owner_daily_report'].sort())
    expect(payloads.every((p) => p.category === 'Utility')).toBe(true)
  })

  it('passes the template validator used by the submit route', () => {
    for (const p of payloads) expect(() => validateTemplatePayload(p)).not.toThrow()
  })

  it('never starts or ends a body with a variable, and has a sample for each one', () => {
    for (const p of payloads) {
      expect(p.body_text.trim()).not.toMatch(/^\{\{\d+\}\}/)
      expect(p.body_text.trim()).not.toMatch(/\{\{\d+\}\}[.!?]?$/)
      expect(p.sample_values?.body).toHaveLength(extractVariableIndices(p.body_text).length)
    }
  })

  it('points the chat button at the inbox on this deployment', () => {
    const lead = payloads.find((p) => p.name === 'owner_new_lead')!
    const button = lead.buttons?.find((b) => b.type === 'URL')
    expect(button).toMatchObject({ type: 'URL', url: 'https://growthxai.example.com/inbox?c={{1}}' })
  })

  it('puts Booked, Call back and Not interested on the lead alerts, before the chat button', () => {
    for (const name of ['owner_new_lead', 'owner_lead_attention']) {
      const p = payloads.find((x) => x.name === name)!
      expect(p.buttons?.map((b) => b.text)).toEqual(['Booked', 'Call back', 'Not interested', 'Open in GrowthXAi'])
    }
  })
})
