import type { SupabaseClient } from '@supabase/supabase-js'
import type { AutomationInput } from './automation-input'

/**
 * Check the pipeline, stage and tag a rule sends leads to really belong to
 * this business (runs on the caller's RLS client, so other businesses' ids
 * are invisible). The stage must also belong to the chosen pipeline.
 */
export async function leadDestinationValid(
  db: SupabaseClient,
  accountId: string,
  v: Pick<AutomationInput, 'lead_pipeline_id' | 'lead_stage_id' | 'lead_tag_id'>,
): Promise<boolean> {
  if (v.lead_pipeline_id && v.lead_stage_id) {
    const [{ data: pipeline }, { data: stage }] = await Promise.all([
      db.from('pipelines').select('id').eq('id', v.lead_pipeline_id).eq('account_id', accountId).maybeSingle(),
      db.from('pipeline_stages').select('id').eq('id', v.lead_stage_id).eq('pipeline_id', v.lead_pipeline_id).maybeSingle(),
    ])
    if (!pipeline || !stage) return false
  }
  if (v.lead_tag_id) {
    const { data: tag } = await db.from('tags').select('id').eq('id', v.lead_tag_id).eq('account_id', accountId).maybeSingle()
    if (!tag) return false
  }
  return true
}

/**
 * Check every tag and stage the AI is allowed to use belongs to this business
 * (RLS client, so other businesses' ids are invisible). Counts must match: one
 * unknown id rejects the whole list.
 */
export async function aiAllowListValid(
  db: SupabaseClient,
  accountId: string,
  v: { allow_tag_ids: string[]; allow_stage_ids: string[] },
): Promise<boolean> {
  if (v.allow_tag_ids.length > 0) {
    const { data } = await db.from('tags').select('id').eq('account_id', accountId).in('id', v.allow_tag_ids)
    if ((data ?? []).length !== v.allow_tag_ids.length) return false
  }
  if (v.allow_stage_ids.length > 0) {
    const { data: pipelines } = await db.from('pipelines').select('id').eq('account_id', accountId)
    const own = ((pipelines ?? []) as { id: string }[]).map((p) => p.id)
    if (own.length === 0) return false
    const { data } = await db.from('pipeline_stages').select('id').in('id', v.allow_stage_ids).in('pipeline_id', own)
    if ((data ?? []).length !== v.allow_stage_ids.length) return false
  }
  return true
}
