import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { PricingError, pricingErrorResponse } from '@/lib/pricing/errors'
import { parsePriceInput } from '@/lib/pricing/input'
import { PRICE_COLUMNS } from '@/lib/pricing/store'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/** PATCH /api/pricing/items/[id] (admin) — replace a priced service's fields. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new PricingError('not_found', 404)
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parsePriceInput(await request.json().catch(() => null))
    if (!parsed.ok) throw new PricingError('invalid')
    const v = parsed.value
    const { data, error } = await supabase
      .from('price_items')
      .update({ name: v.name, details: v.details, max_price_minor: v.maxMinor, min_price_minor: v.minMinor, offer_price_minor: v.offerMinor, starts_from: v.startsFrom, active: v.active })
      .eq('id', id)
      .eq('account_id', accountId)
      .select(PRICE_COLUMNS)
      .maybeSingle()
    if (error?.code === '23505') throw new PricingError('duplicate', 409)
    if (error) throw error
    if (!data) throw new PricingError('not_found', 404)
    return NextResponse.json({ item: data })
  } catch (err) {
    return pricingErrorResponse(err) ?? toErrorResponse(err)
  }
}

/** DELETE /api/pricing/items/[id] (admin). */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new PricingError('not_found', 404)
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const { data, error } = await supabase
      .from('price_items')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new PricingError('not_found', 404)
    return NextResponse.json({ success: true })
  } catch (err) {
    return pricingErrorResponse(err) ?? toErrorResponse(err)
  }
}
