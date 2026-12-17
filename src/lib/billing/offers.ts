// ============================================================
// The launch offer: two ways in, Growth and Pro only.
//   * Start:      pay a flat one-time setup fee and the plan's first 2 months are free.
//                 After that the customer pays monthly, or goes annual.
//   * Best value: pay the annual price up front. Setup is free and the term is 14 months
//                 (12 paid, 2 free).
//   * Upgrade:    a Start customer who goes annual within 45 days of paying the setup fee
//                 gets the setup fee taken off the annual price. They pay the same total as Best
//                 value, and the term is the same 14 months counted from the day they started.
// Pure functions; the admin route applies the result and records the payment.
// ============================================================

export const SETUP_FEE_INR = 2500
export const FREE_MONTHS = 2
export const BEST_VALUE_MONTHS = 14
export const CREDIT_WINDOW_DAYS = 45
export const OFFER_PLAN_IDS = ['growth', 'pro'] as const

export type OfferKind = 'start' | 'best_value' | 'upgrade'
export type OfferPlanId = (typeof OFFER_PLAN_IDS)[number]

export const isOfferKind = (v: unknown): v is OfferKind => v === 'start' || v === 'best_value' || v === 'upgrade'
export const isOfferPlanId = (v: unknown): v is OfferPlanId => OFFER_PLAN_IDS.includes(v as OfferPlanId)

export interface OfferPlan {
  id: string
  price_inr_monthly: number
  price_inr_yearly: number | null
}

export interface OfferState {
  offer: string | null
  offer_started_at: string | null
}

export type OfferResult =
  | {
      ok: true
      patch: Record<string, unknown>
      /** What the customer owes for this step, in rupees. */
      amountInr: number
      /** What to put on the payment record. */
      interval: 'monthly' | 'yearly'
      summary: string
    }
  | { ok: false; error: string }

/** Whole-month addition that stays on the same day where it can (31 Jan + 1 month = end of Feb). */
export function addMonths(from: Date, months: number): Date {
  const d = new Date(from.getTime())
  const day = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + months)
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, last))
  return d
}

export const annualPriceInr = (p: OfferPlan): number => p.price_inr_yearly ?? p.price_inr_monthly * 10

export function planOffer(a: { offer: OfferKind; plan: OfferPlan; existing: OfferState | null; now?: Date }): OfferResult {
  const now = a.now ?? new Date()
  if (!isOfferPlanId(a.plan.id)) return { ok: false, error: 'The launch offer is for the Growth and Pro plans only' }
  const base = {
    status: 'active',
    is_comped: false,
    suspended_reason: null,
    cancel_at_period_end: false,
    plan_id: a.plan.id,
  }
  const currentOffer = a.existing?.offer ?? null

  if (a.offer === 'start') {
    if (currentOffer === 'start' || currentOffer === 'best_value' || currentOffer === 'upgraded') {
      return { ok: false, error: 'This business is already on the launch offer' }
    }
    return {
      ok: true,
      amountInr: SETUP_FEE_INR,
      interval: 'monthly',
      summary: `Setup fee ₹${SETUP_FEE_INR}. ${FREE_MONTHS} months free.`,
      patch: {
        ...base,
        billing_interval: 'monthly',
        current_period_end: addMonths(now, FREE_MONTHS).toISOString(),
        offer: 'start',
        offer_started_at: now.toISOString(),
        setup_fee_inr: SETUP_FEE_INR,
        setup_fee_paid_at: now.toISOString(),
      },
    }
  }

  if (a.offer === 'best_value') {
    if (currentOffer === 'start' || currentOffer === 'best_value' || currentOffer === 'upgraded') {
      return { ok: false, error: 'This business is already on the launch offer. Use "upgrade" for a Start customer going annual' }
    }
    const amountInr = annualPriceInr(a.plan)
    return {
      ok: true,
      amountInr,
      interval: 'yearly',
      summary: `Annual ₹${amountInr}. Setup free. ${BEST_VALUE_MONTHS} months.`,
      patch: {
        ...base,
        billing_interval: 'yearly',
        current_period_end: addMonths(now, BEST_VALUE_MONTHS).toISOString(),
        offer: 'best_value',
        offer_started_at: now.toISOString(),
        setup_fee_inr: 0,
        setup_fee_paid_at: null,
      },
    }
  }

  // upgrade
  if (currentOffer !== 'start' || !a.existing?.offer_started_at) {
    return { ok: false, error: 'Only a business that started with the setup fee can upgrade to annual with the credit' }
  }
  const started = new Date(a.existing.offer_started_at)
  const days = Math.floor((now.getTime() - started.getTime()) / 86_400_000)
  if (!Number.isFinite(days) || days > CREDIT_WINDOW_DAYS) {
    return { ok: false, error: `The ${CREDIT_WINDOW_DAYS}-day window for the setup fee credit has passed (${days} days)` }
  }
  const amountInr = Math.max(0, annualPriceInr(a.plan) - SETUP_FEE_INR)
  return {
    ok: true,
    amountInr,
    interval: 'yearly',
    summary: `Annual ₹${annualPriceInr(a.plan)} less the ₹${SETUP_FEE_INR} setup credit = ₹${amountInr}. ${BEST_VALUE_MONTHS} months from the start date.`,
    patch: {
      ...base,
      billing_interval: 'yearly',
      current_period_end: addMonths(started, BEST_VALUE_MONTHS).toISOString(),
      offer: 'upgraded',
    },
  }
}
