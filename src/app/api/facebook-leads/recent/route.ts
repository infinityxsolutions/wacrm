import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/facebook-leads/recent (viewer) — the raw leads captured through the connected
 * Facebook/Instagram Page, newest first, including every custom question+answer the webhook
 * saved verbatim into `facebook_leads.field_data` (077_facebook_lead_ads.sql). This is the
 * "where did this data go" answer for Meta leads: the webhook already keeps it, nothing here
 * was previously showing it anywhere in the app.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase
      .from('facebook_leads')
      .select('id, leadgen_id, form_id, ad_id, campaign_id, campaign_name, adset_name, ad_name, platform, field_data, contact_id, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(50)
    if (error) throw error
    return NextResponse.json({ leads: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
