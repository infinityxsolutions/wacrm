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
