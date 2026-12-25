import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { supabaseAdmin } from '@/lib/facebook-leads/config'
import { MAX_LOOKBACK_DAYS, recordSync, syncPageLeads } from '@/lib/facebook-leads/sync'

/**
 * POST /api/facebook-leads/sync (admin) — the Settings "Pull missed leads"
 * button: read the connected Page's lead forms and save every lead from the
 * last `days` days (default 7, at most 90, Meta's limit) that the CRM does not
 * have yet. Leads already saved are skipped. Leads more than a day old get a
 * contact, a deal and an owner alert, but no automatic message.
 */
export async function POST(req: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await req.json().catch(() => ({}))) as { days?: unknown }
    const rawDays = typeof body.days === 'number' && Number.isFinite(body.days) ? Math.floor(body.days) : 7
    const days = Math.min(Math.max(rawDays, 1), MAX_LOOKBACK_DAYS)

    const db = supabaseAdmin()
    const { data, error } = await db
      .from('facebook_leads_config')
      .select('page_id, page_access_token_encrypted, is_active')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) throw error
    if (!data) return NextResponse.json({ error: 'Connect a Facebook Page first' }, { status: 400 })

    let token: string
    try {
      token = decrypt(data.page_access_token_encrypted as string)
    } catch {
      return NextResponse.json({ error: 'The saved Page token could not be read; paste the token again and save' }, { status: 400 })
    }

    const startedAt = new Date()
    const result = await syncPageLeads(
      db,
      { accountId, pageId: data.page_id as string, pageAccessToken: token },
      startedAt.getTime() - days * 24 * 60 * 60 * 1000,
    )
    await recordSync(db, accountId, startedAt, result)
    return NextResponse.json({ days, ...result })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[facebook-leads/sync POST]', err)
    return NextResponse.json({ error: 'Could not pull leads' }, { status: 500 })
  }
}
