import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// One place that opens a deal for a new lead, used by every channel that is
// not Instagram (Instagram has its own, older path in lib/instagram/leads.ts):
// Facebook lead ads, Messenger and Facebook comment leads.
//
// Rules:
//   - the stage must belong to the pipeline, and the pipeline to this account
//     (a stale or foreign id simply opens nothing);
//   - a contact that already has an open deal in this account keeps it, so a
//     lead who fills two forms or writes on two channels is one deal;
//   - best effort: any failure is logged and returns null, never thrown, so a
//     pipeline hiccup can never lose the lead itself.
// ============================================================

export interface LeadDealInput {
  accountId: string
  contactId: string
  pipelineId: string | null | undefined
  stageId: string | null | undefined
  title: string
}

export interface LeadDealResult {
  dealId: string
  created: boolean
}

export async function openLeadDeal(db: SupabaseClient, input: LeadDealInput): Promise<LeadDealResult | null> {
  const { accountId, contactId, pipelineId, stageId } = input
  if (!pipelineId || !stageId) return null
  try {
    const { data: pipeline } = await db
      .from('pipelines')
      .select('id')
      .eq('id', pipelineId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!pipeline) return null
    const { data: stage } = await db
      .from('pipeline_stages')
      .select('id')
      .eq('id', stageId)
      .eq('pipeline_id', pipelineId)
      .maybeSingle()
    if (!stage) return null

    const { data: open } = await db
      .from('deals')
      .select('id')
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
      .eq('status', 'open')
      .limit(1)
      .maybeSingle()
    if (open) return { dealId: (open as { id: string }).id, created: false }

    const { data: acct } = await db
      .from('accounts')
      .select('owner_user_id, default_currency')
      .eq('id', accountId)
      .maybeSingle()
    const a = acct as { owner_user_id?: string | null; default_currency?: string | null } | null
    if (!a?.owner_user_id) return null

    const { data: deal, error } = await db
      .from('deals')
      .insert({
        account_id: accountId,
        user_id: a.owner_user_id,
        pipeline_id: pipelineId,
        stage_id: stageId,
        contact_id: contactId,
        title: input.title.slice(0, 200),
        value: 0,
        currency: a.default_currency ?? 'USD',
        status: 'open',
      })
      .select('id')
      .single()
    if (error) throw error
    return { dealId: (deal as { id: string }).id, created: true }
  } catch (err) {
    console.error('[lead deal] could not open a deal:', err instanceof Error ? err.message : err)
    return null
  }
}

/** The contact's open deal in this account, if any. */
export async function findOpenDealId(db: SupabaseClient, accountId: string, contactId: string): Promise<string | null> {
  const { data } = await db
    .from('deals')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data as { id?: string } | null)?.id ?? null
}
