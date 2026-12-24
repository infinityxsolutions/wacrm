import { describe, it, expect, vi } from 'vitest'
import { fakeDb, type Row } from '@/lib/instagram/fake-db.test-util'
import { pickServiceFromAd, pickServiceFromFields, sendFirstTouch, toDialable, toFirstTouchSettings, type FirstTouchDeps } from './first-touch'

const NOW = new Date('2026-12-11T06:00:00Z')
const settings = { account_id: 'A', enabled: true, template_name: 'lead_welcome', language: 'en' }
const approved = { id: 't1', account_id: 'A', name: 'lead_welcome', status: 'APPROVED' }

function world(seed: Record<string, Row[]> = {}, unique: Record<string, string[]> = {}) {
  const f = fakeDb(
    { first_touch_settings: [settings], contacts: [{ id: 'c1', account_id: 'A', name: 'Ravi Kumar', phone: '+919876543210' }], message_templates: [approved], ...seed },
    unique,
    () => NOW,
  )
  const resolve = vi.fn(async () => ({ conversationId: 'cv1', contactId: 'c1' }))
  const send = vi.fn<FirstTouchDeps['send']>(async () => undefined)
  const run = (over: { service?: string | null } = {}) =>
    sendFirstTouch({ db: f.db, resolve, send, now: () => NOW }, { accountId: 'A', contactId: 'c1', source: 'facebook_lead_ad', ...over })
  return { ...f, resolve, send, run }
}

describe('sendFirstTouch', () => {
  it('sends the approved template, starts the follow-up clock and logs it', async () => {
    const t = world()
    expect(await t.run({ service: 'ppf coating' })).toEqual({ status: 'sent' })
    expect(t.send).toHaveBeenCalledWith({ accountId: 'A', conversationId: 'cv1', templateName: 'lead_welcome', language: 'en', params: ['Ravi', 'ppf coating'] })
    expect(t.tables.nurture_contacts![0]).toMatchObject({ account_id: 'A', channel: 'whatsapp', conversation_id: 'cv1', contact_id: 'c1', stage: 'lead', last_inbound_at: NOW.toISOString() })
    expect(t.tables.first_touch_log![0]).toMatchObject({ status: 'sent', source: 'facebook_lead_ad' })
  })

  it('does nothing unless the owner switched it on', async () => {
    for (const seed of [{ first_touch_settings: [] }, { first_touch_settings: [{ ...settings, enabled: false }] }]) {
      const t = world(seed)
      expect(await t.run()).toEqual({ status: 'off' })
      expect(t.send).not.toHaveBeenCalled()
      expect(t.tables.first_touch_log ?? []).toHaveLength(0)
    }
  })

  it('sends nothing while the AI is paused for the account', async () => {
    const t = world({ ai_controls: [{ account_id: 'A', paused: true }] })
    expect(await t.run()).toEqual({ status: 'off' })
    expect(t.send).not.toHaveBeenCalled()
    expect(t.tables.first_touch_log ?? []).toHaveLength(0)
  })

  it('never messages the same lead twice', async () => {
    const t = world({ first_touch_log: [{ account_id: 'A', contact_id: 'c1', status: 'sent' }] }, { first_touch_log: ['contact_id'] })
    expect(await t.run()).toEqual({ status: 'already_sent' })
    expect(t.send).not.toHaveBeenCalled()
  })

  it('can retry after an earlier failure', async () => {
    const t = world({ first_touch_log: [{ account_id: 'A', contact_id: 'c1', status: 'failed' }] })
    expect((await t.run()).status).toBe('sent')
  })

  it('needs a phone number and a known contact', async () => {
    const noPhone = world({ contacts: [{ id: 'c1', account_id: 'A', name: 'Ravi', phone: '' }] })
    expect((await noPhone.run()).status).toBe('no_phone')
    const other = world({ contacts: [{ id: 'c1', account_id: 'B', name: 'Ravi', phone: '+919876543210' }] })
    expect((await other.run()).status).toBe('no_contact')
    expect(noPhone.send).not.toHaveBeenCalled()
    expect(other.send).not.toHaveBeenCalled()
  })

  it('skips someone already in a conversation', async () => {
    const t = world({ messages: [{ id: 'm1', conversation_id: 'cv1', sender_type: 'customer' }] })
    expect((await t.run()).status).toBe('already_talking')
    expect(t.send).not.toHaveBeenCalled()
    expect(t.tables.first_touch_log![0]!.status).toBe('skipped')
  })

  it('respects an opt-out', async () => {
    const t = world({ nurture_contacts: [{ id: 'n1', channel: 'whatsapp', conversation_id: 'cv1', opted_out: true }] })
    expect((await t.run()).status).toBe('opted_out')
    expect(t.send).not.toHaveBeenCalled()
  })

  it('records a clear reason when the template is not approved', async () => {
    const t = world({ message_templates: [{ ...approved, status: 'PENDING' }] })
    const r = await t.run()
    expect(r.status).toBe('no_template')
    expect(r.detail).toContain('not approved')
    expect(t.send).not.toHaveBeenCalled()
    expect(t.tables.first_touch_log![0]).toMatchObject({ status: 'failed' })
  })

  it('records a send failure without throwing and without starting follow-ups', async () => {
    const t = world()
    t.send.mockRejectedValueOnce(new Error('Meta says no'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await t.run()).toEqual({ status: 'failed', detail: 'Meta says no' })
    spy.mockRestore()
    expect(t.tables.nurture_contacts ?? []).toHaveLength(0)
    expect(t.tables.first_touch_log![0]).toMatchObject({ status: 'failed', detail: 'Meta says no' })
  })

  it('does not duplicate an existing follow-up record', async () => {
    const t = world({ nurture_contacts: [{ id: 'n1', channel: 'whatsapp', conversation_id: 'cv1', opted_out: false }] })
    expect((await t.run()).status).toBe('sent')
    expect(t.tables.nurture_contacts).toHaveLength(1)
  })

  it('greets by first name, and by "there" when the name is just the number', async () => {
    const t = world({ contacts: [{ id: 'c1', account_id: 'A', name: '+919876543210', phone: '+919876543210' }] })
    await t.run()
    expect(t.send.mock.calls[0]![0].params).toEqual(['there', 'our services'])
  })
})

describe('phone numbers', () => {
  it('turns a number with a country code into dialable form', () => {
    expect(toDialable('+91 98765 43210')).toBe('+919876543210')
    expect(toDialable('919876543210')).toBe('+919876543210')
    expect(toDialable('+1 (415) 555-0123')).toBe('+14155550123')
  })
  it('refuses a number with no country code instead of guessing one', () => {
    expect(toDialable('9876543210')).toBeNull()
    expect(toDialable('abc')).toBeNull()
    expect(toDialable('')).toBeNull()
  })
  it('records why nothing was sent when the number has no country code', async () => {
    const t = world({ contacts: [{ id: 'c1', account_id: 'A', name: 'Ravi', phone: '9876543210' }] })
    const r = await t.run()
    expect(r).toMatchObject({ status: 'no_phone', detail: 'the phone number has no country code' })
    expect(t.send).not.toHaveBeenCalled()
    expect(t.resolve).not.toHaveBeenCalled()
    expect(t.tables.first_touch_log![0]).toMatchObject({ status: 'failed' })
  })
})

describe('pickServiceFromFields', () => {
  it('finds and tidies the service field', () => {
    expect(pickServiceFromFields([{ name: 'full_name', values: ['A'] }, { name: 'which_service_are_you_interested_in?', values: ['ceramic_coating'] }])).toBe('ceramic coating')
  })
  it('ignores contact fields and returns null when nothing fits', () => {
    expect(pickServiceFromFields([{ name: 'phone_number', values: ['+91'] }, { name: 'email', values: ['a@b.c'] }])).toBeNull()
    expect(pickServiceFromFields([])).toBeNull()
  })
  it('caps a long answer', () => {
    expect(pickServiceFromFields([{ name: 'service', values: ['x'.repeat(100)] }])!.length).toBe(40)
  })
})

describe('toFirstTouchSettings', () => {
  it('defaults to off', () => {
    expect(toFirstTouchSettings(null)).toMatchObject({ enabled: false, templateName: 'lead_welcome', language: 'en' })
  })
})

describe('pickServiceFromAd', () => {
  it('reads the service from the first name that has one', () => {
    expect(pickServiceFromAd(['DENTIX | Lead form | service: Dental implants | Ad 01'])).toBe('Dental implants')
    expect(pickServiceFromAd(['Ad 01', null, 'service=Invisalign'])).toBe('Invisalign')
  })
  it('returns null when no name marks a service', () => {
    expect(pickServiceFromAd(['DENTIX | Implants 15999 | Ad 01', undefined])).toBeNull()
    expect(pickServiceFromAd(['Customer service week', 'selfservice: x'])).toBeNull()
    expect(pickServiceFromAd(['service: | Ad 01'])).toBeNull()
  })
})
