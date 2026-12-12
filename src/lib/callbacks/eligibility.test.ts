import { describe, expect, it } from 'vitest'
import { checkEligibility, describeSkip, type EligibilityInput } from './eligibility'
import { DEFAULT_CALLBACK_SETTINGS } from './settings'

const OPEN = new Date('2026-12-12T06:00:00Z') // 11:30 India
const CLOSED = new Date('2026-12-12T16:00:00Z') // 21:30 India

const base = (over: Partial<EligibilityInput> = {}): EligibilityInput => ({
  settings: { ...DEFAULT_CALLBACK_SETTINGS, enabled: true },
  source: 'website',
  contact: { phone: '919800000001', callOptOut: false, messagingOptedOut: false },
  attemptNo: 1,
  now: OPEN,
  ...over,
})

describe('checkEligibility', () => {
  it('allows an enabled, reachable lead inside hours', () => {
    expect(checkEligibility(base())).toEqual({ ok: true })
  })
  it('is off by default', () => {
    expect(checkEligibility(base({ settings: DEFAULT_CALLBACK_SETTINGS }))).toEqual({ ok: false, reason: 'off' })
  })
  it('skips a source that is not enabled', () => {
    const settings = { ...DEFAULT_CALLBACK_SETTINGS, enabled: true, sources: ['website' as const] }
    expect(checkEligibility(base({ settings, source: 'instagram' }))).toEqual({ ok: false, reason: 'source_off' })
  })
  it('skips a contact with no phone', () => {
    expect(checkEligibility(base({ contact: { phone: null, callOptOut: false, messagingOptedOut: false } }))).toEqual({ ok: false, reason: 'no_phone' })
  })
  it('never calls someone who said do not call, or who opted out of messages', () => {
    expect(checkEligibility(base({ contact: { phone: '1', callOptOut: true, messagingOptedOut: false } }))).toEqual({ ok: false, reason: 'do_not_call' })
    expect(checkEligibility(base({ contact: { phone: '1', callOptOut: false, messagingOptedOut: true } }))).toEqual({ ok: false, reason: 'do_not_call' })
  })
  it('stops after the maximum attempts', () => {
    expect(checkEligibility(base({ attemptNo: 2 })).ok).toBe(true)
    expect(checkEligibility(base({ attemptNo: 3 }))).toEqual({ ok: false, reason: 'max_attempts' })
  })
  it('waits for the next window outside hours, and says when', () => {
    const r = checkEligibility(base({ now: CLOSED }))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.reason).toBe('outside_hours')
      expect(r.retryAt?.toISOString()).toBe('2026-12-13T03:30:00.000Z')
    }
  })
  it('an opt-out beats the hours check (it is final, not a delay)', () => {
    const r = checkEligibility(base({ now: CLOSED, contact: { phone: '1', callOptOut: true, messagingOptedOut: false } }))
    expect(r).toEqual({ ok: false, reason: 'do_not_call' })
  })
  it('has a plain description for every reason', () => {
    for (const r of ['off', 'source_off', 'no_phone', 'do_not_call', 'max_attempts', 'outside_hours'] as const) {
      expect(describeSkip(r).length).toBeGreaterThan(5)
    }
  })
})
