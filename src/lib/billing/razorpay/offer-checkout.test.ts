import { describe, expect, it, vi } from 'vitest'
import { fakeDb } from './fake-db.test-util'
import { createRazorpay } from './index'
import { BillingError, startCheckout, startOfferCheckout } from './subscribe'
import { processRazorpayEvent } from './webhook'
import type { RazorpayEvent } from './events'
import type { RazorpayClient } from './razorpay.types'

const NOW = new Date('2026-12-17T10:00:00Z')

const fakeRazorpay = () =>
  ({
    enabled: true,
    testMode: true,
    createPlan: vi.fn(async () => ({ id: 'plan_new' })),
    createSubscription: vi.fn(async () => ({ id: 'sub_new', status: 'created', shortUrl: 'https://rzp.io/i/sub' })),
    createPaymentLink: vi.fn(async () => ({ id: 'plink_1', shortUrl: 'https://rzp.io/i/link' })),
    cancelSubscription: vi.fn(),
  }) as unknown as RazorpayClient & { createPaymentLink: ReturnType<typeof vi.fn>; createSubscription: ReturnType<typeof vi.fn> }

const plans = [
  { id: 'growth', name: 'Growth', price_inr_monthly: 2499, price_inr_yearly: 24990, is_public: true, razorpay_plans: { monthly: { id: 'plan_m', amount_inr: 2499 } } },
  { id: 'pro', name: 'Pro', price_inr_monthly: 4999, price_inr_yearly: 49990, is_public: true, razorpay_plans: {} },
  { id: 'starter', name: 'Starter', price_inr_monthly: 999, price_inr_yearly: 9990, is_public: true, razorpay_plans: {} },
]
const sub = (over: Record<string, unknown> = {}) => ({ account_id: 'A', status: 'trialing', is_comped: false, razorpay_subscription_id: null, offer: null, offer_started_at: null, current_period_end: null, ...over })

describe('Razorpay client', () => {
  it('creates a payment link in paise, with our reference, notes and expiry', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'plink_1', short_url: 'https://rzp.io/i/x' }), { status: 200 }))
    const r = createRazorpay({ RAZORPAY_KEY_ID: 'rzp_test_a', RAZORPAY_KEY_SECRET: 's' }, { fetch: fetchMock as never })
    const out = await r.createPaymentLink({ amountPaise: 250000, description: 'Setup', referenceId: 'lo_1', notes: { kind: 'launch_offer' }, callbackUrl: 'https://x.test/settings', expireBy: 1_800_000_000 })
    expect(out).toEqual({ id: 'plink_1', shortUrl: 'https://rzp.io/i/x' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.razorpay.com/v1/payment_links')
    expect(JSON.parse(init.body as string)).toMatchObject({ amount: 250000, currency: 'INR', accept_partial: false, reference_id: 'lo_1', notes: { kind: 'launch_offer' }, callback_url: 'https://x.test/settings', expire_by: 1_800_000_000 })
  })
  it('sends start_at on a subscription only when given', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 's', status: 'created', short_url: 'u' }), { status: 200 }))
    const r = createRazorpay({ RAZORPAY_KEY_ID: 'k', RAZORPAY_KEY_SECRET: 's' }, { fetch: fetchMock as never })
    await r.createSubscription({ razorpayPlanId: 'p', totalCount: 1, notes: {} })
    await r.createSubscription({ razorpayPlanId: 'p', totalCount: 1, notes: {}, startAt: 1_800_000_000 })
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string))
    expect(bodies[0]).not.toHaveProperty('start_at')
    expect(bodies[1].start_at).toBe(1_800_000_000)
  })
})

describe('startOfferCheckout', () => {
  it('Start: a payment link for the flat setup fee, on either plan', async () => {
    for (const planId of ['growth', 'pro']) {
      const { db } = fakeDb({ plans, account_subscriptions: [sub()] })
      const rzp = fakeRazorpay()
      const out = await startOfferCheckout(db, rzp, { accountId: 'A', planId, offer: 'start', callbackUrl: 'https://x.test/settings', now: NOW })
      expect(out).toEqual({ url: 'https://rzp.io/i/link', amountInr: 2500 })
      const req = rzp.createPaymentLink.mock.calls[0]![0]
      expect(req.amountPaise).toBe(250000)
      expect(req.notes).toMatchObject({ kind: 'launch_offer', account_id: 'A', plan_id: planId, offer: 'start', as_of: NOW.toISOString() })
      expect(req.referenceId.length).toBeLessThanOrEqual(40)
    }
  })
  it('Best value: the annual price', async () => {
    const { db } = fakeDb({ plans, account_subscriptions: [sub()] })
    const rzp = fakeRazorpay()
    const out = await startOfferCheckout(db, rzp, { accountId: 'A', planId: 'pro', offer: 'best_value', now: NOW })
    expect(out.amountInr).toBe(49990)
    expect(rzp.createPaymentLink.mock.calls[0]![0].amountPaise).toBe(4999000)
  })
  it('Upgrade inside 45 days: the annual price less the setup fee', async () => {
    const { db } = fakeDb({ plans, account_subscriptions: [sub({ status: 'active', offer: 'start', offer_started_at: '2026-12-01T10:00:00Z' })] })
    const out = await startOfferCheckout(db, fakeRazorpay(), { accountId: 'A', planId: 'growth', offer: 'upgrade', now: NOW })
    expect(out.amountInr).toBe(22490)
  })
  it('refuses an upgrade after day 45, a second offer, Starter, comped and suspended accounts', async () => {
    const cases: [Record<string, unknown>, string, string, string][] = [
      [{ status: 'active', offer: 'start', offer_started_at: '2026-10-01T10:00:00Z' }, 'growth', 'upgrade', 'offer_unavailable'],
      [{ status: 'active', offer: 'best_value', offer_started_at: '2026-12-01T10:00:00Z' }, 'growth', 'start', 'offer_unavailable'],
      [{}, 'starter', 'start', 'offer_unavailable'],
      [{ is_comped: true }, 'growth', 'start', 'comped'],
      [{ status: 'suspended' }, 'growth', 'start', 'suspended'],
    ]
    for (const [over, planId, offer, code] of cases) {
      const { db } = fakeDb({ plans, account_subscriptions: [sub(over)] })
      const rzp = fakeRazorpay()
      await expect(startOfferCheckout(db, rzp, { accountId: 'A', planId, offer: offer as 'start', now: NOW })).rejects.toMatchObject({ code })
      expect(rzp.createPaymentLink).not.toHaveBeenCalled()
    }
    expect(BillingError).toBeDefined()
  })
})

describe('auto-renewal for a customer on the launch offer', () => {
  it('starts the first charge when the paid or free months end', async () => {
    const end = new Date(Date.now() + 40 * 86_400_000)
    const { db } = fakeDb({ plans, account_subscriptions: [sub({ status: 'active', offer: 'start', current_period_end: end.toISOString() })] })
    const rzp = fakeRazorpay()
    await startCheckout(db, rzp, { accountId: 'A', planId: 'growth', interval: 'monthly' })
    expect(rzp.createSubscription.mock.calls[0]![0].startAt).toBe(Math.floor(end.getTime() / 1000))
  })
  it('charges straight away for everyone else', async () => {
    const { db } = fakeDb({ plans, account_subscriptions: [sub()] })
    const rzp = fakeRazorpay()
    await startCheckout(db, rzp, { accountId: 'A', planId: 'growth', interval: 'monthly' })
    expect(rzp.createSubscription.mock.calls[0]![0]).not.toHaveProperty('startAt')
  })
})

const paid = (over: { amount?: number; notes?: Record<string, string>; paymentId?: string } = {}): RazorpayEvent => ({
  event: 'payment_link.paid',
  payload: {
    payment_link: { entity: { id: 'plink_1', notes: over.notes ?? { kind: 'launch_offer', account_id: 'A', plan_id: 'growth', offer: 'start', as_of: NOW.toISOString() } } },
    payment: { entity: { id: over.paymentId ?? 'pay_1', amount: over.amount ?? 250000, currency: 'INR', status: 'captured', method: 'upi', created_at: Math.floor(NOW.getTime() / 1000) } },
  },
})
const seed = (s: Record<string, unknown> = {}) => ({ plans, account_subscriptions: [sub(s)] })

describe('payment_link.paid', () => {
  it('Start: activates the plan for 2 months and records the setup fee', async () => {
    const { db, tables } = fakeDb(seed(), { billing_events: 'event_id' })
    const r = await processRazorpayEvent(db, paid(), 'e1')
    expect(r.status).toBe('processed')
    expect(tables.account_subscriptions![0]).toMatchObject({ status: 'active', plan_id: 'growth', offer: 'start', setup_fee_inr: 2500, billing_interval: 'monthly' })
    expect(tables.billing_payments![0]).toMatchObject({ razorpay_payment_id: 'pay_1', amount_paise: 250000, plan_id: 'growth' })
    expect(tables.billing_events![0]!.processed_at).toBeTruthy()
    expect(tables.billing_events![0]!.error).toBeNull()
  })
  it('a redelivered event changes nothing the second time', async () => {
    const { db, tables } = fakeDb(seed(), { billing_events: 'event_id' })
    await processRazorpayEvent(db, paid(), 'e1')
    const end = tables.account_subscriptions![0]!.current_period_end
    tables.account_subscriptions![0]!.status = 'past_due'
    expect((await processRazorpayEvent(db, paid(), 'e1')).status).toBe('duplicate')
    expect(tables.account_subscriptions![0]!.status).toBe('past_due')
    expect(tables.account_subscriptions![0]!.current_period_end).toBe(end)
  })
  it('Best value: 14 months, yearly', async () => {
    const { db, tables } = fakeDb(seed(), { billing_events: 'event_id' })
    await processRazorpayEvent(db, paid({ amount: 2499000, notes: { kind: 'launch_offer', account_id: 'A', plan_id: 'growth', offer: 'best_value', as_of: NOW.toISOString() } }), 'e2')
    expect(tables.account_subscriptions![0]).toMatchObject({ status: 'active', offer: 'best_value', billing_interval: 'yearly', setup_fee_inr: 0 })
  })
  it('Upgrade: honoured at the price from the day the link was made, even if paid after day 45', async () => {
    const { db, tables } = fakeDb(seed({ status: 'active', offer: 'start', offer_started_at: '2026-12-01T10:00:00Z' }), { billing_events: 'event_id' })
    await processRazorpayEvent(db, paid({ amount: 2249000, notes: { kind: 'launch_offer', account_id: 'A', plan_id: 'growth', offer: 'upgrade', as_of: '2027-01-10T10:00:00Z' } }), 'e3')
    expect(tables.account_subscriptions![0]).toMatchObject({ offer: 'upgraded', billing_interval: 'yearly' })
    expect(new Date(String(tables.account_subscriptions![0]!.current_period_end)).toISOString()).toBe('2028-02-01T10:00:00.000Z')
  })
  it('records the payment but does not change the plan when the amount is wrong', async () => {
    const { db, tables } = fakeDb(seed(), { billing_events: 'event_id' })
    const r = await processRazorpayEvent(db, paid({ amount: 100 }), 'e4')
    expect(r.status).toBe('ignored')
    expect(tables.account_subscriptions![0]).toMatchObject({ status: 'trialing', offer: null })
    expect(tables.billing_payments).toHaveLength(1)
    expect(String(tables.billing_events![0]!.error)).toMatch(/not applied/)
  })
  it('records the payment but leaves a suspended account suspended', async () => {
    const { db, tables } = fakeDb(seed({ status: 'suspended' }), { billing_events: 'event_id' })
    expect((await processRazorpayEvent(db, paid(), 'e5')).status).toBe('ignored')
    expect(tables.account_subscriptions![0]!.status).toBe('suspended')
    expect(tables.billing_payments).toHaveLength(1)
  })
  it('flags a second payment for an account already on the offer, without changing it', async () => {
    const { db, tables } = fakeDb(seed({ status: 'active', offer: 'best_value', offer_started_at: NOW.toISOString() }), { billing_events: 'event_id' })
    expect((await processRazorpayEvent(db, paid(), 'e6')).status).toBe('ignored')
    expect(tables.account_subscriptions![0]!.offer).toBe('best_value')
    expect(tables.billing_payments).toHaveLength(1)
  })
  it('ignores a payment link that is not ours', async () => {
    const { db, tables } = fakeDb(seed(), { billing_events: 'event_id' })
    const r = await processRazorpayEvent(db, paid({ notes: {} }), 'e7')
    expect(r.status).toBe('ignored')
    expect(tables.billing_payments ?? []).toHaveLength(0)
    expect(tables.account_subscriptions![0]!.status).toBe('trialing')
  })
})
