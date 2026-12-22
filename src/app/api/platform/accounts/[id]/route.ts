import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import {
  auditPlatformAction,
  parseAccountAction,
  platformDb,
  requirePlatformAdmin,
  subscriptionPatch,
} from '@/lib/platform/admin'
import { planOffer } from '@/lib/billing/offers'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/platform/accounts/:id — change one business's subscription:
 * extend trial, change plan, suspend, reactivate, comp. Platform admins
 * only; every change is audit-logged.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requirePlatformAdmin()
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid account id' }, { status: 400 })

    const parsed = parseAccountAction(await request.json().catch(() => null))
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const db = platformDb()
    if (parsed.action === 'set_plan') {
      const { data: plan } = await db.from('plans').select('id').eq('id', parsed.planId).maybeSingle()
      if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 400 })
    }

    if (parsed.action === 'record_offer') {
      const [{ data: plan }, { data: existing, error: exErr }] = await Promise.all([
        db.from('plans').select('id, price_inr_monthly, price_inr_yearly').eq('id', parsed.planId).maybeSingle(),
        db.from('account_subscriptions').select('account_id, offer, offer_started_at').eq('account_id', id).maybeSingle(),
      ])
      if (exErr) throw exErr
      if (!plan) return NextResponse.json({ error: 'Plan not found' }, { status: 400 })
      const result = planOffer({ offer: parsed.offer, plan, existing })
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: 400 })

      const { error: offerErr } = existing
        ? await db.from('account_subscriptions').update(result.patch).eq('account_id', id)
        : await db.from('account_subscriptions').insert({ account_id: id, ...result.patch })
      if (offerErr) {
        console.error('[platform/accounts/:id] offer save failed:', offerErr)
        return NextResponse.json({ error: 'Could not update the subscription' }, { status: 500 })
      }
      // The payment record feeds the revenue history. A payment of ₹0 (a full credit) is not recorded.
      if (result.amountInr > 0) {
        const { error: payErr } = await db.from('billing_payments').insert({
          account_id: id,
          razorpay_payment_id: `offer_${parsed.offer}_${id}_${Date.now()}`,
          plan_id: parsed.planId,
          billing_interval: result.interval,
          amount_paise: Math.round(result.amountInr * 100),
          currency: 'INR',
          status: 'captured',
          method: 'offline',
        })
        if (payErr) console.error('[platform/accounts/:id] offer payment log failed:', payErr)
      }
      await auditPlatformAction(db, {
        actorEmail: admin.email,
        action: parsed.action,
        accountId: id,
        details: { ...parsed, amountInr: result.amountInr, before: existing ?? null },
      })
      return NextResponse.json({ success: true, amount_inr: result.amountInr, summary: result.summary })
    }

    const { data: current, error: curErr } = await db
      .from('account_subscriptions')
      .select('account_id, status, trial_ends_at, plan_id')
      .eq('account_id', id)
      .maybeSingle()
    if (curErr) throw curErr

    const patch = subscriptionPatch(parsed, current ?? { trial_ends_at: null, status: 'trialing' })
    const { error: saveErr } = current
      ? await db.from('account_subscriptions').update(patch).eq('account_id', id)
      : await db.from('account_subscriptions').insert({ account_id: id, plan_id: 'starter', ...patch })
    if (saveErr) {
      console.error('[platform/accounts/:id] save failed:', saveErr)
      return NextResponse.json({ error: 'Could not update the subscription' }, { status: 500 })
    }

    // Record the offline payment for revenue history (billing_payments is
    // what /admin's "Monthly revenue" and the account's own payment list
    // read from), using whatever plan is on the account right now.
    if (parsed.action === 'mark_paid_offline') {
      const planId = current?.plan_id ?? 'starter'
      const { data: plan } = await db
        .from('plans')
        .select('price_inr_monthly, price_inr_yearly')
        .eq('id', planId)
        .maybeSingle()
      // Months-at-a-time, not a fixed monthly/yearly price: 12 full years
      // use the yearly price if set (it's usually discounted), every other
      // count is the monthly price times however many months were paid for.
      const years = Math.floor(parsed.months / 12)
      const remMonths = parsed.months % 12
      const amountInr =
        years > 0
          ? years * (plan?.price_inr_yearly ?? (plan?.price_inr_monthly ?? 0) * 10) + remMonths * (plan?.price_inr_monthly ?? 0)
          : parsed.months * (plan?.price_inr_monthly ?? 0)
      const { error: payErr } = await db.from('billing_payments').insert({
        account_id: id,
        razorpay_payment_id: `offline_${id}_${Date.now()}`,
        plan_id: planId,
        billing_interval: parsed.months % 12 === 0 ? 'yearly' : 'monthly',
        amount_paise: Math.round(amountInr * 100),
        currency: 'INR',
        status: 'captured',
        method: 'offline',
      })
      if (payErr) console.error('[platform/accounts/:id] offline payment log failed:', payErr)
    }

    await auditPlatformAction(db, {
      actorEmail: admin.email,
      action: parsed.action,
      accountId: id,
      details: { ...parsed, before: current ?? null },
    })
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/platform/accounts/:id?confirm=<exact account name>
 *
 * Permanently deletes a business: the account row (cascading to every
 * tenant table — contacts, messages, broadcasts, subscriptions, payments)
 * and the auth login of any member who was only on this account. There is
 * no undo. Platform admins only; the exact account name must be passed as
 * `confirm` so a stray click can't wipe the wrong business, and the action
 * is audit-logged (against no account, since the account no longer exists
 * by the time the log is written — the deleted id/name are in `details`).
 */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requirePlatformAdmin()
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid account id' }, { status: 400 })

    const db = platformDb()
    const { data: account, error: accErr } = await db.from('accounts').select('id, name').eq('id', id).maybeSingle()
    if (accErr) throw accErr
    if (!account) return NextResponse.json({ error: 'Business not found' }, { status: 404 })

    const confirm = new URL(request.url).searchParams.get('confirm') ?? ''
    if (confirm.trim() !== account.name) {
      return NextResponse.json({ error: 'confirm must exactly match the business name' }, { status: 400 })
    }

    const { data: result, error: rpcErr } = await db.rpc('platform_delete_account', { target_account_id: id })
    if (rpcErr) {
      console.error('[platform/accounts/:id] delete failed:', rpcErr)
      if (rpcErr.message?.includes('has_sub_accounts')) {
        return NextResponse.json({ error: 'Delete this business\'s sub-accounts first' }, { status: 409 })
      }
      return NextResponse.json({ error: 'Could not delete the business' }, { status: 500 })
    }

    await auditPlatformAction(db, {
      actorEmail: admin.email,
      action: 'delete_account',
      accountId: null,
      details: { ...(result as Record<string, unknown>) },
    })
    return NextResponse.json({ success: true, ...(result as Record<string, unknown>) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
