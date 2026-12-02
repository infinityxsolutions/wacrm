import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements, planErrorFromDb } from '@/lib/billing/entitlements'
import { parseAutomationInput } from '@/lib/instagram/automation-input'
import { leadDestinationValid } from '@/lib/instagram/lead-destination'
import { instagramErrorResponse } from '@/lib/instagram/route-errors'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** PATCH /api/instagram/automations/[id] (admin+) — `{ is_active }` toggles; a full body edits the rule. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    let patch: Record<string, unknown>
    if (body && Object.keys(body).length === 1 && typeof body.is_active === 'boolean') {
      patch = { is_active: body.is_active }
    } else {
      const parsed = parseAutomationInput(body)
      if (!parsed.ok) return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: parsed.error }, { status: 400 })
      if (!(await leadDestinationValid(supabase, accountId, parsed.value))) {
        return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: 'destination' }, { status: 400 })
      }
      patch = { ...parsed.value }
    }

    const { data, error } = await supabase
      .from('instagram_automations')
      .update(patch)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
    if (error) {
      const planErr = planErrorFromDb(error)
      if (planErr) throw planErr
      console.error('[instagram/automations PATCH] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    if (!data || data.length === 0) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}

/** DELETE /api/instagram/automations/[id] (admin+). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId } = await requireRole('admin')
    const { error } = await supabase.from('instagram_automations').delete().eq('id', id).eq('account_id', accountId)
    if (error) {
      console.error('[instagram/automations DELETE] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
