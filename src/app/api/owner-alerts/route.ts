import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { getT } from '@/lib/i18n/translate'
import {
  DAILY_REPORT_TEMPLATE,
  MAX_OWNER_ALERT_RECIPIENTS,
  OWNER_ALERT_LANGUAGE,
  OWNER_ALERT_TEMPLATES,
  ownerAlertTemplatePayloads,
} from '@/lib/owner-alerts/alerts'
import { parseNewRecipient } from '@/lib/owner-alerts/input'
import { transcriptionConfigured } from '@/lib/owner-alerts/transcribe'

const t = getT('Api')

const RECIPIENT_COLUMNS = 'id, name, phone, events, enabled, created_at'

/**
 * GET /api/owner-alerts (admin) — the business's owner alert numbers, whether
 * each owner template is approved for its WhatsApp number, the templates ready
 * to submit, and the latest alerts sent.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const templateNames = [...Object.values(OWNER_ALERT_TEMPLATES), DAILY_REPORT_TEMPLATE]
    const [recipients, templates, recent, replies] = await Promise.all([
      supabase.from('owner_alert_recipients').select(RECIPIENT_COLUMNS).eq('account_id', accountId).order('created_at', { ascending: true }),
      supabase.from('message_templates').select('name, language, status').eq('account_id', accountId).in('name', templateNames),
      supabase
        .from('owner_alert_log')
        .select('id, event, status, detail, created_at, owner_alert_recipients(name, phone), contacts(name)')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(20),
      supabase
        .from('owner_alert_replies')
        .select('id, kind, outcome, body, created_at, owner_alert_recipients(name, phone), contacts(name)')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(20),
    ])
    if (recipients.error) throw recipients.error

    const statusByName = new Map<string, string>()
    for (const row of (templates.data ?? []) as { name: string; language: string | null; status: string | null }[]) {
      // Prefer the English row; any language counts when that's all there is.
      if (!statusByName.has(row.name) || (row.language ?? '').startsWith(OWNER_ALERT_LANGUAGE)) {
        statusByName.set(row.name, (row.status ?? 'DRAFT').toUpperCase())
      }
    }
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://growthxai.adonaidigitals.com'
    return NextResponse.json({
      recipients: recipients.data ?? [],
      max: MAX_OWNER_ALERT_RECIPIENTS,
      templates: templateNames.map((name) => ({ name, status: statusByName.get(name) ?? null })),
      templatePayloads: ownerAlertTemplatePayloads(siteUrl),
      recent: recent.data ?? [],
      replies: replies.data ?? [],
      transcription: transcriptionConfigured(),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/owner-alerts (admin) — add a number that gets owner alerts. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseNewRecipient(await request.json().catch(() => null))
    if (!parsed.ok) {
      return NextResponse.json({ error: t(`ownerAlerts.errors.${parsed.error}`), code: parsed.error }, { status: 400 })
    }

    const { count } = await supabase
      .from('owner_alert_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if ((count ?? 0) >= MAX_OWNER_ALERT_RECIPIENTS) {
      return NextResponse.json(
        { error: t('ownerAlerts.errors.limit', { max: MAX_OWNER_ALERT_RECIPIENTS }), code: 'limit' },
        { status: 400 },
      )
    }

    const { data, error } = await supabase
      .from('owner_alert_recipients')
      .insert({ account_id: accountId, created_by: userId, ...parsed.value })
      .select(RECIPIENT_COLUMNS)
      .single()
    if (error) {
      if ((error as { code?: string }).code === '23505') {
        return NextResponse.json({ error: t('ownerAlerts.errors.duplicate'), code: 'duplicate' }, { status: 409 })
      }
      throw error
    }
    return NextResponse.json({ recipient: data }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
