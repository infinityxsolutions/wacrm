import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { PricingError, pricingErrorResponse } from '@/lib/pricing/errors'
import { parsePriceInput } from '@/lib/pricing/input'
import { PRICE_COLUMNS } from '@/lib/pricing/store'

/** GET /api/pricing/items (admin) — the price list, including each minimum. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { data, error } = await supabase
      .from('price_items')
      .select(PRICE_COLUMNS)
      .eq('account_id', accountId)
      .order('name', { ascending: true })
      .limit(200)
    if (error) throw error
    return NextResponse.json({ items: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/pricing/items (admin) — add a priced service. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parsePriceInput(await request.json().catch(() => null))
    if (!parsed.ok) throw new PricingError('invalid')
    const v = parsed.value
    const { data, error } = await supabase
      .from('price_items')
      .insert({
        account_id: accountId,
        name: v.name,
        details: v.details,
        max_price_minor: v.maxMinor,
        min_price_minor: v.minMinor,
        offer_price_minor: v.offerMinor,
        starts_from: v.startsFrom,
        active: v.active,
      })
      .select(PRICE_COLUMNS)
      .single()
    if (error?.code === '23505') throw new PricingError('duplicate', 409)
    if (error) throw error
    return NextResponse.json({ item: data }, { status: 201 })
  } catch (err) {
    return pricingErrorResponse(err) ?? toErrorResponse(err)
  }
}
