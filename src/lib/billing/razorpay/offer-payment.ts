import type { SupabaseClient } from '@supabase/supabase-js'
import { isOfferKind, isOfferPlanId, planOffer } from '../offers'
import { readNotes, type RazorpayEvent } from './events'
import { toPaise } from './pricing'

export type OfferPaymentResult =
  | { status: 'processed' }
  | { status: 'ignored'; reason: string }

/**
 * A launch-offer payment link was paid (Razorpay event `payment_link.paid`). Applies the same rules the
 * Admin "Record launch offer" button uses, so both routes end in the same state. The payment is always
 * recorded. The account changes only when the link is ours, the amount matches what the rules say it
 * should be, and the account is not suspended. Anything else is left for a person to look at, and the
 * reason is saved on the event.
 */
export async function applyOfferPayment(
  db: SupabaseClient,
  event: RazorpayEvent,
  eventId: string,
  now: Date = new Date(),
): Promise<OfferPaymentResult> {
  const link = event.payload?.payment_link?.entity
  const payment = event.payload?.payment?.entity
  const notes = readNotes(link?.notes)

  const finish = async (accountId: string | null, note: string | null): Promise<void> => {
    const { error } = await db
      .from('billing_events')
      .update({ processed_at: new Date().toISOString(), account_id: accountId, error: note })
      .eq('event_id', eventId)
    if (error) throw error
  }

  // Payment links made by hand in the Razorpay dashboard are not ours.
  if (notes.kind !== 'launch_offer') {
    await finish(null, 'not a launch offer payment')
    return { status: 'ignored', reason: 'not a launch offer payment' }
  }
  const accountId = notes.account_id
  const planId = notes.plan_id
  const offer = notes.offer
  if (!accountId || !isOfferPlanId(planId) || !isOfferKind(offer) || !payment?.id || typeof payment.amount !== 'number') {
    await finish(accountId ?? null, 'launch offer payment with missing details')
    return { status: 'ignored', reason: 'missing details' }
  }
  const asOf = notes.as_of ? new Date(notes.as_of) : now
  const priceDate = Number.isFinite(asOf.getTime()) ? asOf : now

  const [{ data: plan, error: planErr }, { data: sub, error: subErr }] = await Promise.all([
    db.from('plans').select('id, price_inr_monthly, price_inr_yearly').eq('id', planId).maybeSingle(),
    db.from('account_subscriptions').select('account_id, status, offer, offer_started_at').eq('account_id', accountId).maybeSingle(),
  ])
  if (planErr) throw planErr
  if (subErr) throw subErr
  if (!plan || !sub) {
    await finish(accountId, 'launch offer payment for an unknown plan or account')
    return { status: 'ignored', reason: 'unknown plan or account' }
  }

  const result = planOffer({
    offer,
    plan: plan as { id: string; price_inr_monthly: number; price_inr_yearly: number | null },
    existing: { offer: (sub as { offer: string | null }).offer, offer_started_at: (sub as { offer_started_at: string | null }).offer_started_at },
    // An upgrade is priced on the day the link was made; a new start counts from the day it was paid.
    now: offer === 'upgrade' ? priceDate : now,
  })

  const record = async (interval: 'monthly' | 'yearly' | null) => {
    const { error } = await db.from('billing_payments').upsert(
      {
        account_id: accountId,
        razorpay_payment_id: payment.id,
        razorpay_subscription_id: null,
        razorpay_invoice_id: payment.invoice_id ?? null,
        plan_id: planId,
        billing_interval: interval,
        amount_paise: payment.amount,
        currency: payment.currency ?? 'INR',
        status: payment.status ?? 'captured',
        method: payment.method ?? null,
        paid_at: payment.created_at ? new Date(payment.created_at * 1000).toISOString() : now.toISOString(),
      },
      { onConflict: 'razorpay_payment_id' },
    )
    if (error) throw error
  }

  if (!result.ok) {
    await record(null)
    await finish(accountId, `Payment received but not applied: ${result.error}`)
    return { status: 'ignored', reason: result.error }
  }
  if (payment.amount !== toPaise(result.amountInr)) {
    await record(result.interval)
    await finish(accountId, `Payment received but not applied: paid ${payment.amount / 100}, expected ${result.amountInr}`)
    return { status: 'ignored', reason: 'amount mismatch' }
  }
  await record(result.interval)
  if ((sub as { status: string }).status === 'suspended') {
    await finish(accountId, 'Payment received but the account is suspended, so the plan was not changed')
    return { status: 'ignored', reason: 'suspended' }
  }
  const { error } = await db.from('account_subscriptions').update(result.patch).eq('account_id', accountId)
  if (error) throw error
  await finish(accountId, null)
  return { status: 'processed' }
}
