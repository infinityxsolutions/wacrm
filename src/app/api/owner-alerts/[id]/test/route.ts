import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getT } from '@/lib/i18n/translate'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { sendOwnerAlert } from '@/lib/owner-alerts/send'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/**
 * POST /api/owner-alerts/[id]/test (admin) — send one sample "new lead" alert to
 * this number, so the owner sees it arrive. Uses the approved owner_new_lead
 * template, so it is a normal paid utility message.
 */
export async function POST(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('ownerAlerts.errors.notFound') }, { status: 404 })
    const { supabase, accountId, userId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const limit = checkRateLimit(`owner-alert-test:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    // The number must belong to the caller's own business (RLS-scoped read).
    const { data: own } = await supabase
      .from('owner_alert_recipients')
      .select('id, enabled')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (!own) return NextResponse.json({ error: t('ownerAlerts.errors.notFound') }, { status: 404 })
    if (!(own as { enabled: boolean }).enabled) {
      return NextResponse.json({ error: t('ownerAlerts.errors.disabled'), code: 'disabled' }, { status: 400 })
    }

    // Sending and logging run as the service role: the log is server-written only.
    const result = await sendOwnerAlert(
      { db: supabaseAdmin() },
      accountId,
      { event: 'new_lead', contactId: '', source: 'whatsapp', askedAbout: 'a test alert from GrowthXAi settings' },
      {
        onlyRecipientId: id,
        logEvent: 'test',
        dedupeKeyOverride: `test:${Date.now()}`,
        contextOverride: { contactName: 'Test lead', contactPhone: '910000000000' },
      },
    )
    if (result.sent > 0) return NextResponse.json({ ok: true })
    const code = result.reason ?? 'failed'
    return NextResponse.json({ error: t(`ownerAlerts.errors.test_${code}`), code }, { status: 400 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
