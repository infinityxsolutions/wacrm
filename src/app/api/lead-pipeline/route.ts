import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { aiAllowListValid, leadDestinationValid } from '@/lib/instagram/lead-destination'
import { parseLeadPipelineSettings } from '@/lib/pipeline/destination-input'
import { platformDb } from '@/lib/platform/admin'

/**
 * GET /api/lead-pipeline — where Facebook lead ads, Messenger and Facebook
 * comment leads open their deal, and which stages the WhatsApp/Messenger AI
 * may move a deal into. (Instagram keeps its own settings on its AI page.)
 */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const db = platformDb()
    const [{ data: fb }, { data: ai }] = await Promise.all([
      db.from('facebook_leads_config').select('lead_pipeline_id, lead_stage_id').eq('account_id', accountId).maybeSingle(),
      db.from('ai_configs').select('allow_stage_ids').eq('account_id', accountId).maybeSingle(),
    ])
    const f = fb as { lead_pipeline_id?: string | null; lead_stage_id?: string | null } | null
    const a = ai as { allow_stage_ids?: string[] | null } | null
    return NextResponse.json({
      settings: {
        leadPipelineId: f?.lead_pipeline_id ?? null,
        leadStageId: f?.lead_stage_id ?? null,
        aiStageIds: a?.allow_stage_ids ?? [],
      },
      facebookConnected: !!fb,
      aiConfigured: !!ai,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/lead-pipeline (admin+) — save both settings. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`lead-pipeline:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const parsed = parseLeadPipelineSettings(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: 'Invalid settings', field: parsed.error }, { status: 400 })
    const v = parsed.value

    // Ownership checks run on the caller's RLS client: other businesses' ids are invisible.
    const destOk = await leadDestinationValid(supabase, accountId, { lead_pipeline_id: v.leadPipelineId, lead_stage_id: v.leadStageId, lead_tag_id: null })
    const listOk = await aiAllowListValid(supabase, accountId, { allow_tag_ids: [], allow_stage_ids: v.aiStageIds })
    if (!destOk || !listOk) return NextResponse.json({ error: 'That pipeline or stage is not in this business', field: destOk ? 'aiStageIds' : 'destination' }, { status: 400 })

    const db = platformDb()
    const { data: fb } = await db.from('facebook_leads_config').select('account_id').eq('account_id', accountId).maybeSingle()
    if (fb) {
      const { error } = await db
        .from('facebook_leads_config')
        .update({ lead_pipeline_id: v.leadPipelineId, lead_stage_id: v.leadStageId })
        .eq('account_id', accountId)
      if (error) throw error
    } else if (v.leadPipelineId) {
      return NextResponse.json({ error: 'Connect a Facebook Page first', field: 'destination' }, { status: 409 })
    }

    const { data: ai } = await db.from('ai_configs').select('account_id').eq('account_id', accountId).maybeSingle()
    if (ai) {
      const { error } = await db.from('ai_configs').update({ allow_stage_ids: v.aiStageIds }).eq('account_id', accountId)
      if (error) throw error
    } else if (v.aiStageIds.length > 0) {
      return NextResponse.json({ error: 'Set up the AI agent first', field: 'aiStageIds' }, { status: 409 })
    }
    return NextResponse.json({ success: true, settings: v })
  } catch (err) {
    console.error('[lead-pipeline PUT]', err instanceof Error ? err.message : err)
    return toErrorResponse(err)
  }
}
