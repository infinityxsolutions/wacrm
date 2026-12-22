import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { auditPlatformAction, platformDb, requirePlatformAdmin } from '@/lib/platform/admin'
import { parseSubAccountRequest, subAccountErrorMessage } from '@/lib/platform/sub-accounts'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import type { Entitlements } from '@/lib/billing/entitlements'

const MAX_ACCOUNTS = 500

/**
 * GET /api/platform/accounts — every business on the platform with its
 * plan, status, owner and this month's usage. Platform admins only.
 */
export async function GET() {
  try {
    await requirePlatformAdmin()
    const db = platformDb()

    const { data: accounts, error } = await db
      .from('accounts')
      .select('id, name, owner_user_id, parent_account_id, created_at')
      .order('created_at', { ascending: false })
      .limit(MAX_ACCOUNTS)
    if (error) throw error

    const nameById = new Map((accounts ?? []).map((a) => [a.id, a.name]))
    const ownerIds = [...new Set((accounts ?? []).map((a) => a.owner_user_id))]
    const { data: owners } = ownerIds.length
      ? await db.from('profiles').select('user_id, email, full_name').in('user_id', ownerIds)
      : { data: [] }
    const ownerById = new Map((owners ?? []).map((o) => [o.user_id, o]))

    const { data: subs } = await db
      .from('account_subscriptions')
      .select('account_id, offer, razorpay_subscription_id')
      .in('account_id', (accounts ?? []).map((a) => a.id))
    const subById = new Map((subs ?? []).map((s) => [s.account_id, s]))

    const rows = await Promise.all(
      (accounts ?? []).map(async (a) => {
        const { data: ent, error: entErr } = await db.rpc('get_account_entitlements', {
          target_account_id: a.id,
        })
        if (entErr) console.error('[platform/accounts] entitlements failed for', a.id, entErr)
        const owner = ownerById.get(a.owner_user_id)
        return {
          id: a.id,
          name: a.name,
          parent_account_id: a.parent_account_id ?? null,
          parent_name: a.parent_account_id ? (nameById.get(a.parent_account_id) ?? null) : null,
          created_at: a.created_at,
          owner_email: owner?.email ?? null,
          owner_name: owner?.full_name ?? null,
          entitlements: (ent as Entitlements | null) ?? null,
          offer: subById.get(a.id)?.offer ?? null,
          has_paid_subscription: !!subById.get(a.id)?.razorpay_subscription_id,
        }
      }),
    )
    return NextResponse.json({ accounts: rows, truncated: (accounts ?? []).length === MAX_ACCOUNTS })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/platform/accounts — create a sub-account under the signed-in
 * platform admin's own login (no separate sign-up), optionally copying
 * another business's setup. Body:
 *   { name, source_account_id?, copy?: { pipelines?: bool, ... }, plan_id?, comped? }
 * Platform admins only; audit-logged. The new business is NOT switched to.
 */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdmin()
    const limit = checkRateLimit(`platform-subaccount:${admin.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const parsed = parseSubAccountRequest(await request.json().catch(() => null))
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const db = platformDb()

    // The admin's primary business is the parent.
    const { data: parent, error: parentErr } = await db
      .from('accounts')
      .select('id')
      .eq('owner_user_id', admin.userId)
      .is('parent_account_id', null)
      .maybeSingle()
    if (parentErr) throw parentErr
    if (!parent) {
      return NextResponse.json({ error: 'Your login has no primary business to put this under' }, { status: 409 })
    }

    if (parsed.planId) {
      const { data: plan, error: planErr } = await db.from('plans').select('id').eq('id', parsed.planId).maybeSingle()
      if (planErr) throw planErr
      if (!plan) return NextResponse.json({ error: 'Unknown plan' }, { status: 400 })
    }

    const { data: created, error: rpcErr } = await db.rpc('create_sub_account', {
      p_owner_user_id: admin.userId,
      p_parent_account_id: parent.id,
      p_name: parsed.name,
      p_source_account_id: parsed.sourceAccountId,
      p_copy: parsed.copy,
    })
    if (rpcErr) {
      console.error('[platform/accounts] create sub-account failed:', rpcErr)
      const { status, error } = subAccountErrorMessage(rpcErr.message)
      return NextResponse.json({ error }, { status })
    }
    const result = created as { account_id: string; copied: Record<string, number> }

    // The 062 trigger gave it the default trial; apply the chosen plan.
    const patch: Record<string, unknown> = {}
    if (parsed.planId) patch.plan_id = parsed.planId
    if (parsed.comped) patch.is_comped = true
    if (Object.keys(patch).length > 0) {
      const { error: subErr } = await db.from('account_subscriptions').update(patch).eq('account_id', result.account_id)
      if (subErr) console.error('[platform/accounts] sub-account plan update failed:', subErr)
    }

    await auditPlatformAction(db, {
      actorEmail: admin.email,
      action: 'create_sub_account',
      accountId: result.account_id,
      details: {
        name: parsed.name,
        parent_account_id: parent.id,
        source_account_id: parsed.sourceAccountId,
        copied: result.copied,
        plan_id: parsed.planId,
        comped: parsed.comped,
      },
    })

    return NextResponse.json({ success: true, account_id: result.account_id, copied: result.copied }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
