import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { getT } from '@/lib/i18n/translate'
import { parseCaptureSettings } from '@/lib/lead-capture/input'
import { loadConfigForAccount, saveConfig } from '@/lib/lead-capture/store'

const t = getT('Api')

/**
 * GET /api/lead-capture/settings (admin) — the website and Google form settings (including the
 * keys, which only admins can read) and the latest leads received through them.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const config = await loadConfigForAccount(supabase, accountId)
    const { data: recent, error } = await supabase
      .from('lead_captures')
      .select('id, channel, name, phone, email, campaign, is_test, created_at, contact_id')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(20)
    if (error) throw error
    return NextResponse.json({ config, recent: recent ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PUT /api/lead-capture/settings (admin) — switch capture on or off, change the allowed website
 * origins or the default country code, or rotate one of the two keys. The first save creates
 * the keys.
 */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseCaptureSettings(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: t('leadCapture.errors.invalid'), code: 'invalid' }, { status: 400 })
    const config = await saveConfig(supabase, accountId, parsed.value)
    return NextResponse.json({ config })
  } catch (err) {
    return toErrorResponse(err)
  }
}
