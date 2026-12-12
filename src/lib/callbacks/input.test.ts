import { describe, expect, it } from 'vitest'
import { parseCallbackSettingsInput } from './input'
import { DEFAULT_CALLBACK_SETTINGS } from './settings'

const valid = {
  enabled: true,
  timezone: 'Asia/Kolkata',
  hoursStartMin: 540,
  hoursEndMin: 1200,
  delayMinutes: 5,
  maxAttempts: 2,
  retryAfterMinutes: 180,
  noticeTemplate: 'callback_notice',
  noticeLanguage: 'en',
  sources: ['website', 'website', 'instagram'],
  businessName: '  Gloss Garage ',
}

describe('parseCallbackSettingsInput', () => {
  it('accepts a valid form, trims and de-duplicates', () => {
    const r = parseCallbackSettingsInput(valid)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.sources).toEqual(['website', 'instagram'])
      expect(r.value.businessName).toBe('Gloss Garage')
    }
  })
  it('the defaults are themselves valid', () => {
    expect(parseCallbackSettingsInput({ ...DEFAULT_CALLBACK_SETTINGS }).ok).toBe(true)
  })
  it.each([
    ['not an object', null],
    ['enabled missing', { ...valid, enabled: undefined }],
    ['unknown zone', { ...valid, timezone: 'Mars/Olympus' }],
    ['start after end', { ...valid, hoursStartMin: 1200, hoursEndMin: 540 }],
    ['start equals end', { ...valid, hoursStartMin: 600, hoursEndMin: 600 }],
    ['end beyond the day', { ...valid, hoursEndMin: 1441 }],
    ['delay zero', { ...valid, delayMinutes: 0 }],
    ['delay too long', { ...valid, delayMinutes: 121 }],
    ['four attempts', { ...valid, maxAttempts: 4 }],
    ['retry too soon', { ...valid, retryAfterMinutes: 29 }],
    ['fractional', { ...valid, delayMinutes: 5.5 }],
    ['bad template', { ...valid, noticeTemplate: 'Bad Name' }],
    ['bad language', { ...valid, noticeLanguage: 'english-us-extra' }],
    ['unknown source', { ...valid, sources: ['sms'] }],
    ['sources not a list', { ...valid, sources: 'website' }],
    ['name too long', { ...valid, businessName: 'x'.repeat(61) }],
    ['name with markup', { ...valid, businessName: '<b>x</b>' }],
  ])('rejects %s', (_label, input) => {
    expect(parseCallbackSettingsInput(input).ok).toBe(false)
  })
  it('accepts the boundaries', () => {
    expect(parseCallbackSettingsInput({ ...valid, hoursStartMin: 0, hoursEndMin: 1440, delayMinutes: 120, maxAttempts: 3, retryAfterMinutes: 1440, sources: [] }).ok).toBe(true)
  })
})
