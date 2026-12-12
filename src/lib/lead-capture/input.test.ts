import { describe, expect, it } from 'vitest'
import { normalizeOrigin, originAllowed, parseCaptureSettings, parseGoogleLead, parseWebsiteLead } from './input'

describe('parseWebsiteLead', () => {
  it('reads the usual fields, with forgiving names', () => {
    const r = parseWebsiteLead({ full_name: 'Asha Rao', mobile: '98765 43210', email: 'Asha@Example.com', interested_in: 'Ceramic coating', message: 'Hatchback', utm_campaign: 'festival', utm_source: 'google', page_url: 'https://x.test/ceramic' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.honeypot).toBe(false)
    expect(r.lead).toMatchObject({ channel: 'website', externalId: null, name: 'Asha Rao', phoneRaw: '98765 43210', email: 'asha@example.com', campaign: 'festival', service: 'Ceramic coating', isTest: false })
    expect(r.lead.details).toMatchObject({ message: 'Hatchback', page_url: 'https://x.test/ceramic', utm_source: 'google' })
  })

  it('joins first and last name, and falls back to the UTM source for the campaign', () => {
    const r = parseWebsiteLead({ first_name: 'Asha', last_name: 'Rao', phone: '+919876543210', utm_source: 'instagram' })
    expect(r.ok && r.lead.name).toBe('Asha Rao')
    expect(r.ok && r.lead.campaign).toBe('instagram')
  })

  it('needs a phone number or a valid email', () => {
    expect(parseWebsiteLead({ name: 'No contact details' }).ok).toBe(false)
    expect(parseWebsiteLead({ name: 'Bad', email: 'not-an-email' }).ok).toBe(false)
    expect(parseWebsiteLead({ email: 'a@b.co' }).ok).toBe(true)
    expect(parseWebsiteLead({ phone: '9876543210' }).ok).toBe(true)
  })

  it('rejects things that are not an object', () => {
    for (const v of [null, undefined, 'x', 5, [], [{ phone: '1' }]]) expect(parseWebsiteLead(v).ok).toBe(false)
  })

  it('flags the hidden trap field', () => {
    const r = parseWebsiteLead({ phone: '9876543210', hp: 'http://spam.example' })
    expect(r.ok && r.honeypot).toBe(true)
  })

  it('trims, strips control characters and caps long values', () => {
    const r = parseWebsiteLead({ phone: '9876543210', name: `  ${'x'.repeat(300)}\u0000  `, message: 'm'.repeat(5000) })
    expect(r.ok && r.lead.name).toHaveLength(100)
    expect(r.ok && (r.lead.details.message as string)).toHaveLength(1000)
  })
})

describe('parseGoogleLead', () => {
  const payload = {
    lead_id: 'LEAD-1',
    api_version: '1.0',
    form_id: 777,
    campaign_id: 12345,
    adgroup_id: 6,
    creative_id: 7,
    gcl_id: 'CjwKxyz',
    google_key: 'the-key',
    is_test: false,
    user_column_data: [
      { column_id: 'FULL_NAME', column_name: 'Full Name', string_value: 'Asha Rao' },
      { column_id: 'EMAIL', column_name: 'User Email', string_value: 'asha@example.com' },
      { column_id: 'PHONE_NUMBER', column_name: 'User Phone', string_value: '+919876543210' },
      { column_id: 'service_wanted', column_name: 'Which service are you looking for?', string_value: 'ceramic_coating' },
    ],
  }

  it('reads the standard columns, the campaign and the custom question', () => {
    const r = parseGoogleLead(payload)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.googleKey).toBe('the-key')
    expect(r.lead).toMatchObject({ channel: 'google', externalId: 'LEAD-1', name: 'Asha Rao', phoneRaw: '+919876543210', email: 'asha@example.com', campaign: 'Google campaign 12345', service: 'ceramic coating', isTest: false })
    expect(r.lead.details).toMatchObject({ form_id: '777', campaign_id: '12345', gclid: 'CjwKxyz' })
  })

  it('builds the name from first and last when there is no full name', () => {
    const r = parseGoogleLead({ lead_id: 'L2', user_column_data: [{ column_id: 'FIRST_NAME', string_value: 'Asha' }, { column_id: 'LAST_NAME', string_value: 'Rao' }, { column_id: 'PHONE_NUMBER', string_value: '9876543210' }] })
    expect(r.ok && r.lead.name).toBe('Asha Rao')
  })

  it('marks Google test leads', () => {
    expect(parseGoogleLead({ ...payload, is_test: true }).ok && (parseGoogleLead({ ...payload, is_test: true }) as { lead: { isTest: boolean } }).lead.isTest).toBe(true)
  })

  it('needs a lead id, tolerates missing columns and a missing key', () => {
    expect(parseGoogleLead({ ...payload, lead_id: undefined }).ok).toBe(false)
    expect(parseGoogleLead({ lead_id: 'L3' }).ok).toBe(true)
    const noKey = parseGoogleLead({ lead_id: 'L4' })
    expect(noKey.ok && noKey.googleKey).toBeNull()
    expect(parseGoogleLead('nope').ok).toBe(false)
  })

  it('ignores malformed columns instead of failing the lead', () => {
    const r = parseGoogleLead({ lead_id: 'L5', user_column_data: [null, 'x', { column_id: 7 }, { column_id: 'PHONE_NUMBER', string_value: '9876543210' }] })
    expect(r.ok && r.lead.phoneRaw).toBe('9876543210')
  })
})

describe('origins', () => {
  it('normalises to scheme, host and port only', () => {
    expect(normalizeOrigin('https://Example.com')).toBe('https://example.com')
    expect(normalizeOrigin(' https://example.com/ ')).toBe('https://example.com')
    expect(normalizeOrigin('http://localhost:3000')).toBe('http://localhost:3000')
  })
  it.each(['example.com', 'ftp://example.com', 'https://example.com/path', 'https://example.com?x=1', 'https://user:pw@example.com', '', null, 5])('rejects %s', (v) => {
    expect(normalizeOrigin(v)).toBeNull()
  })
  it('allows any origin when none are listed, and only listed ones otherwise', () => {
    expect(originAllowed('https://anything.test', [])).toBe(true)
    expect(originAllowed(null, ['https://a.test'])).toBe(true)
    expect(originAllowed('https://a.test', ['https://a.test'])).toBe(true)
    expect(originAllowed('https://A.test', ['https://a.test'])).toBe(true)
    expect(originAllowed('https://evil.test', ['https://a.test'])).toBe(false)
    expect(originAllowed('not a url', ['https://a.test'])).toBe(false)
  })
})

describe('parseCaptureSettings', () => {
  it('accepts a partial change and tidies the values', () => {
    expect(parseCaptureSettings({ enabled: true, allowedOrigins: ['https://A.test/', 'https://a.test'], defaultCountryCode: '+91' })).toEqual({
      ok: true,
      value: { enabled: true, allowedOrigins: ['https://a.test'], defaultCountryCode: '91' },
    })
    expect(parseCaptureSettings({ rotate: 'google' })).toEqual({ ok: true, value: { rotate: 'google' } })
    expect(parseCaptureSettings({})).toEqual({ ok: true, value: {} })
  })
  it.each([
    { enabled: 'yes' },
    { allowedOrigins: 'https://a.test' },
    { allowedOrigins: ['not-a-url'] },
    { allowedOrigins: Array.from({ length: 11 }, (_, i) => `https://s${i}.test`) },
    { defaultCountryCode: '0' },
    { defaultCountryCode: '9999' },
    { defaultCountryCode: 'ab' },
    { rotate: 'both' },
    null,
    [],
  ])('rejects %j', (v) => {
    expect(parseCaptureSettings(v).ok).toBe(false)
  })
})
