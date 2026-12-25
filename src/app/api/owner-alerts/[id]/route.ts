import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { getT } from '@/lib/i18n/translate'
import { parseRecipientInput } from '@/lib/owner-alerts/input'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/** PATCH /api/owner-alerts/[id] (admin) — change a number's name, alerts, or switch it on or off. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('ownerAlerts.errors.notFound') }, { status: 404 })
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseRecipientInput(await request.json().catch(() => null), true)
    if (!parsed.ok) {
      return NextResponse.json({ error: t(`ownerAlerts.errors.${parsed.error}`), code: parsed.error }, { status: 400 })
    }
    const { data, error } = await supabase
      .from('owner_alert_recipients')
      .update(parsed.value)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id, name, phone, events, enabled, created_at')
      .maybeSingle()
    if (error) {
      if ((error as { code?: string }).code === '23505') {
        return NextResponse.json({ error: t('ownerAlerts.errors.duplicate'), code: 'duplicate' }, { status: 409 })
      }
      throw error
    }
    if (!data) return NextResponse.json({ error: t('ownerAlerts.errors.notFound') }, { status: 404 })
    return NextResponse.json({ recipient: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE /api/owner-alerts/[id] (admin) — stop sending alerts to a number and remove it. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('ownerAlerts.errors.notFound') }, { status: 404 })
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const { data, error } = await supabase
      .from('owner_alert_recipients')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
      .maybeSingle()
    if (error) throw error
    if (!data) return NextResponse.json({ error: t('ownerAlerts.errors.notFound') }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
