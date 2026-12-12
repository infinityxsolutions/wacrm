import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { FIRST_TOUCH_COLUMNS, toFirstTouchSettings } from '@/lib/first-touch/first-touch'
import { parseFirstTouchInput } from '@/lib/first-touch/input'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * GET /api/first-touch/settings (admin) — the instant-first-message settings, whether the
 * template is approved, and the latest attempts so the owner can see what happened.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { data: row, error } = await supabase.from('first_touch_settings').select(FIRST_TOUCH_COLUMNS).eq('account_id', accountId).maybeSingle()
    if (error) throw error
    const settings = toFirstTouchSettings((row as Parameters<typeof toFirstTouchSettings>[0]) ?? null)

    const { data: tmpl } = await supabase
      .from('message_templates')
      .select('status')
      .eq('account_id', accountId)
      .eq('name', settings.templateName)
      .limit(1)
      .maybeSingle()
    const { data: recent } = await supabase
      .from('first_touch_log')
      .select('id, source, status, detail, created_at, contacts(name, phone)')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(15)
    return NextResponse.json({
      settings,
      templateStatus: (tmpl as { status?: string } | null)?.status ?? null,
      recent: recent ?? [],
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/first-touch/settings (admin) — switch the instant first message on or off, or change its template. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseFirstTouchInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: t('firstTouch.errors.invalid'), code: 'invalid' }, { status: 400 })
    const v = parsed.value
    const { error } = await supabase
      .from('first_touch_settings')
      .upsert({ account_id: accountId, enabled: v.enabled, template_name: v.templateName, language: v.language }, { onConflict: 'account_id' })
    if (error) throw error
    return NextResponse.json({ settings: v })
  } catch (err) {
    return toErrorResponse(err)
  }
}
