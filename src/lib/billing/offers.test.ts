import { describe, expect, it } from 'vitest'
import { addMonths, annualPriceInr, planOffer, SETUP_FEE_INR } from './offers'

const growth = { id: 'growth', price_inr_monthly: 2499, price_inr_yearly: 24990 }
const pro = { id: 'pro', price_inr_monthly: 4999, price_inr_yearly: 49990 }
const NOW = new Date('2026-12-17T10:00:00Z')
const iso = (v: unknown) => new Date(String(v)).toISOString()

describe('Start: setup fee, 2 months free', () => {
  it('charges the flat setup fee on either plan and grants 2 months', () => {
    for (const plan of [growth, pro]) {
      const r = planOffer({ offer: 'start', plan, existing: null, now: NOW })
      if (!r.ok) throw new Error(r.error)
      expect(r.amountInr).toBe(2500)
      expect(SETUP_FEE_INR).toBe(2500)
      expect(r.patch).toMatchObject({ status: 'active', is_comped: false, plan_id: plan.id, billing_interval: 'monthly', offer: 'start', setup_fee_inr: 2500 })
      expect(iso(r.patch.current_period_end)).toBe('2027-02-17T10:00:00.000Z')
      expect(iso(r.patch.setup_fee_paid_at)).toBe(NOW.toISOString())
    }
  })
  it('is refused for a second offer on the same business', () => {
    const r = planOffer({ offer: 'start', plan: growth, existing: { offer: 'start', offer_started_at: NOW.toISOString() }, now: NOW })
    expect(r.ok).toBe(false)
  })
})

describe('Best value: annual up front, 14 months, setup free', () => {
  it('charges the annual price and grants 14 months', () => {
    const g = planOffer({ offer: 'best_value', plan: growth, existing: null, now: NOW })
    const p = planOffer({ offer: 'best_value', plan: pro, existing: null, now: NOW })
    if (!g.ok || !p.ok) throw new Error('expected ok')
    expect(g.amountInr).toBe(24990)
    expect(p.amountInr).toBe(49990)
    expect(g.patch).toMatchObject({ billing_interval: 'yearly', offer: 'best_value', setup_fee_inr: 0, setup_fee_paid_at: null })
    expect(iso(g.patch.current_period_end)).toBe('2028-02-17T10:00:00.000Z')
  })
  it('falls back to ten months when no yearly price is set', () => {
    expect(annualPriceInr({ id: 'growth', price_inr_monthly: 2499, price_inr_yearly: null })).toBe(24990)
  })
})

describe('Upgrade: a Start customer goes annual and the setup fee is credited', () => {
  const started = new Date('2026-12-01T10:00:00Z')
  const existing = { offer: 'start', offer_started_at: started.toISOString() }
  it('takes the setup fee off and ends 14 months after the start date', () => {
    const r = planOffer({ offer: 'upgrade', plan: growth, existing, now: new Date('2027-01-10T10:00:00Z') }) // day 40
    if (!r.ok) throw new Error(r.error)
    expect(r.amountInr).toBe(22490)
    expect(r.patch).toMatchObject({ billing_interval: 'yearly', offer: 'upgraded' })
    expect(iso(r.patch.current_period_end)).toBe('2028-02-01T10:00:00.000Z')
  })
  it('makes the total equal Best value: setup fee plus the upgrade payment', () => {
    const r = planOffer({ offer: 'upgrade', plan: pro, existing, now: new Date('2027-01-10T10:00:00Z') })
    if (!r.ok) throw new Error(r.error)
    expect(SETUP_FEE_INR + r.amountInr).toBe(49990)
  })
  it('works on day 45 and not on day 46', () => {
    expect(planOffer({ offer: 'upgrade', plan: growth, existing, now: new Date(started.getTime() + 45 * 86_400_000) }).ok).toBe(true)
    const late = planOffer({ offer: 'upgrade', plan: growth, existing, now: new Date(started.getTime() + 46 * 86_400_000) })
    expect(late.ok).toBe(false)
    if (!late.ok) expect(late.error).toMatch(/45-day/)
  })
  it('is refused unless the business started with the setup fee', () => {
    expect(planOffer({ offer: 'upgrade', plan: growth, existing: null, now: NOW }).ok).toBe(false)
    expect(planOffer({ offer: 'upgrade', plan: growth, existing: { offer: 'best_value', offer_started_at: started.toISOString() }, now: NOW }).ok).toBe(false)
  })
})

describe('plans', () => {
  it('the offer is for Growth and Pro only', () => {
    expect(planOffer({ offer: 'start', plan: { id: 'starter', price_inr_monthly: 999, price_inr_yearly: 9990 }, existing: null, now: NOW }).ok).toBe(false)
  })
})

describe('addMonths', () => {
  it('stays on the same day, and clamps to the end of a short month', () => {
    expect(addMonths(new Date('2026-12-17T00:00:00Z'), 2).toISOString()).toBe('2027-02-17T00:00:00.000Z')
    expect(addMonths(new Date('2026-12-31T00:00:00Z'), 2).toISOString()).toBe('2027-02-28T00:00:00.000Z')
    expect(addMonths(new Date('2026-12-17T00:00:00Z'), 14).toISOString()).toBe('2028-02-17T00:00:00.000Z')
  })
})
