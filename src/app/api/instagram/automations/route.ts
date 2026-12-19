import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements, planErrorFromDb } from '@/lib/billing/entitlements'
import { MAX_ICE_BREAKERS, parseAutomationInput } from '@/lib/instagram/automation-input'
import { getPublicConnection } from '@/lib/instagram/connection'
import { leadDestinationValid } from '@/lib/instagram/lead-destination'
import { InstagramRouteError, instagramErrorResponse } from '@/lib/instagram/route-errors'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const COLUMNS =
  'id, name, trigger_source, trigger_type, trigger_value, media_id, reply_mode, dm_message, public_replies, is_active, hit_count, created_at, capture_phone, capture_prompt, capture_thanks, lead_pipeline_id, lead_stage_id, lead_tag_id, require_follow, follow_prompt'

/** GET /api/instagram/automations (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('instagram_automations')
      .select(COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
    if (error) {
      console.error('[instagram/automations GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    return NextResponse.json({ automations: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/instagram/automations (admin+) — create a rule. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ig-automation:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const parsed = parseAutomationInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: parsed.error }, { status: 400 })

    if (!(await leadDestinationValid(supabase, accountId, parsed.value))) {
      return NextResponse.json({ error: t('instagram.errors.invalid_automation'), code: 'invalid_automation', field: 'destination' }, { status: 400 })
    }

    const connection = await getPublicConnection(supabase, accountId)
    if (!connection) throw new InstagramRouteError('not_connected', 409)

    if (parsed.value.trigger_source === 'ice_breaker') {
      const { count } = await supabase
        .from('instagram_automations')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .eq('trigger_source', 'ice_breaker')
      if ((count ?? 0) >= MAX_ICE_BREAKERS) {
        return NextResponse.json({ error: t('instagram.errors.tooManyIceBreakers'), code: 'too_many_ice_breakers' }, { status: 409 })
      }
    }

    const { data, error } = await supabase
      .from('instagram_automations')
      .insert({ account_id: accountId, connection_id: connection.id, created_by: userId, ...parsed.value })
      .select('id')
      .single()
    if (error || !data) {
      const planErr = planErrorFromDb(error)
      if (planErr) throw planErr
      console.error('[instagram/automations POST] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    return NextResponse.json({ id: (data as { id: string }).id })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
