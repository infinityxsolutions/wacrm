import type { SupabaseClient } from '@supabase/supabase-js'

export interface ConnectedNetworks {
  instagram: boolean
  facebook: boolean
}

/** Which networks a business has connected and usable, for the page and for scheduling. */
export async function connectedNetworks(supabase: SupabaseClient, accountId: string): Promise<ConnectedNetworks> {
  const [ig, fb] = await Promise.all([
    supabase.from('instagram_connections').select('status').eq('account_id', accountId).maybeSingle(),
    supabase.from('facebook_leads_config').select('is_active').eq('account_id', accountId).maybeSingle(),
  ])
  return {
    instagram: (ig.data as { status: string } | null)?.status === 'active',
    facebook: (fb.data as { is_active: boolean } | null)?.is_active === true,
  }
}
