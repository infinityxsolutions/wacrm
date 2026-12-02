import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements, planErrorFromDb } from '@/lib/billing/entitlements'
import { dealStatusFor, parseLeadUpdate } from '@/lib/instagram/lead-status'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** PATCH /api/instagram/leads/[id] (agent+) — move a lead through its stages or add notes. A won or lost lead also closes its CRM deal. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId } = await requireRole('agent')
    assertWritable(await getEntitlements(supabase, accountId))

    const parsed = parseLeadUpdate(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: t('instagram.errors.invalidLead') }, { status: 400 })

    const { data, error } = await supabase
      .from('instagram_leads')
      .update(parsed.value)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id, deal_id')
    if (error) {
      const planErr = planErrorFromDb(error)
      if (planErr) throw planErr
      console.error('[instagram/leads PATCH] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    const lead = (data as { id: string; deal_id: string | null }[] | null)?.[0]
    if (!lead) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })

    // Keep the CRM pipeline in step (best effort: the lead update already succeeded).
    if (parsed.value.status && lead.deal_id) {
      const { error: dealErr } = await supabase
        .from('deals')
        .update({ status: dealStatusFor(parsed.value.status) })
        .eq('id', lead.deal_id)
        .eq('account_id', accountId)
      if (dealErr) console.error('[instagram/leads PATCH] deal sync failed:', dealErr.message)
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
