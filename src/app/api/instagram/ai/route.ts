import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements, planErrorFromDb } from '@/lib/billing/entitlements'
import { loadAiConfig } from '@/lib/ai/config'
import { AI_SETTINGS_DEFAULTS, parseAiSettings } from '@/lib/instagram/ai-settings-input'
import { getPublicConnection } from '@/lib/instagram/connection'
import { aiAllowListValid, leadDestinationValid } from '@/lib/instagram/lead-destination'
import { InstagramRouteError, instagramErrorResponse } from '@/lib/instagram/route-errors'
import { platformDb } from '@/lib/platform/admin'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const COLUMNS = 'enabled, max_replies, ask_phone, goal, guardrails, lead_pipeline_id, lead_stage_id, lead_tag_id, allow_tag_ids, allow_stage_ids, mode, nurture_enabled'

/** GET /api/instagram/ai — the AI settings, and whether the business's AI agent is set up (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const [{ data, error }, config] = await Promise.all([
      supabase.from('instagram_ai_settings').select(COLUMNS).eq('account_id', accountId).maybeSingle(),
      loadAiConfig(platformDb(), accountId).catch(() => null),
    ])
    if (error) {
      console.error('[instagram/ai GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    return NextResponse.json({ settings: data ?? AI_SETTINGS_DEFAULTS, ai_ready: !!config })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/instagram/ai (admin+) — save the AI settings. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ig-ai-settings:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const parsed = parseAiSettings(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: parsed.error }, { status: 400 })
    if (!(await leadDestinationValid(supabase, accountId, parsed.value))) {
      return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: 'destination' }, { status: 400 })
    }

    if (!(await aiAllowListValid(supabase, accountId, parsed.value))) {
      return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: 'allow_list' }, { status: 400 })
    }

    const connection = await getPublicConnection(supabase, accountId)
    if (!connection) throw new InstagramRouteError('not_connected', 409)

    const { error } = await supabase
      .from('instagram_ai_settings')
      .upsert({ connection_id: connection.id, account_id: accountId, ...parsed.value }, { onConflict: 'connection_id' })
    if (error) {
      const planErr = planErrorFromDb(error)
      if (planErr) throw planErr
      console.error('[instagram/ai PUT] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
