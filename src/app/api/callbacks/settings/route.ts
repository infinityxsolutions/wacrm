import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { loadAiConfig } from '@/lib/ai/config'
import { getT } from '@/lib/i18n/translate'
import { parseCallbackSettingsInput } from '@/lib/callbacks/input'
import { NOTICE_TEMPLATE_BODY } from '@/lib/callbacks/script'
import { CALLBACK_COLUMNS, toCallbackRow, toCallbackSettings, type CallbackSettingsRow } from '@/lib/callbacks/settings'

const t = getT('Api')

/**
 * GET /api/callbacks/settings (admin) — the call-back settings, whether everything a call needs is in
 * place (approved message template, voice calling, AI agent, price list), and the latest attempts.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const { data: row, error } = await supabase.from('callback_settings').select(CALLBACK_COLUMNS).eq('account_id', accountId).maybeSingle()
    if (error) throw error
    const settings = toCallbackSettings((row as CallbackSettingsRow | null) ?? null)

    const [tmpl, plivo, ai, prices, recent, tagRows, stageRows] = await Promise.all([
      supabase.from('message_templates').select('status').eq('account_id', accountId).eq('name', settings.noticeTemplate).limit(1).maybeSingle(),
      supabase.from('plivo_config').select('plivo_phone_number, is_active').eq('account_id', accountId).maybeSingle(),
      loadAiConfig(supabase, accountId).catch(() => null),
      supabase.from('price_items').select('id').eq('account_id', accountId).eq('active', true).limit(1),
      supabase
        .from('callback_attempts')
        .select('id, source, status, detail, summary, quote_service, quote_minor, handed_over, attempt_no, created_at, contacts(name, phone)')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(20),
      supabase.from('tags').select('id, name').eq('account_id', accountId).order('name').limit(200),
      supabase.from('pipeline_stages').select('id, name, position, pipelines!inner(name, account_id)').eq('pipelines.account_id', accountId).order('position').limit(200),
    ])
    const stages = ((stageRows.data ?? []) as unknown as { id: string; name: string; pipelines: { name: string } | { name: string }[] }[]).map((s) => ({
      id: s.id,
      name: s.name,
      pipelineName: (Array.isArray(s.pipelines) ? s.pipelines[0]?.name : s.pipelines?.name) ?? '',
    }))
    const plivoRow = plivo.data as { plivo_phone_number?: string | null; is_active?: boolean } | null
    return NextResponse.json({
      settings,
      noticeBody: NOTICE_TEMPLATE_BODY,
      checks: {
        templateStatus: (tmpl.data as { status?: string } | null)?.status ?? null,
        voiceReady: plivoRow?.is_active === true && Boolean(plivoRow.plivo_phone_number),
        aiReady: ai !== null,
        hasPrices: Array.isArray(prices.data) && prices.data.length > 0,
      },
      recent: recent.data ?? [],
      options: { tags: tagRows.data ?? [], stages },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/callbacks/settings (admin) — save the settings. Switching `enabled` off stops every pending call at its next step. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseCallbackSettingsInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: t('callbacks.errors.invalid'), code: 'invalid' }, { status: 400 })
    const { error } = await supabase.from('callback_settings').upsert({ account_id: accountId, ...toCallbackRow(parsed.value) }, { onConflict: 'account_id' })
    if (error) throw error
    return NextResponse.json({ settings: parsed.value })
  } catch (err) {
    return toErrorResponse(err)
  }
}
