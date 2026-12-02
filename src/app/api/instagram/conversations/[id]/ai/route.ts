import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** POST /api/instagram/conversations/[id]/ai (agent+) — `{ enabled }` pauses the AI on this chat or resumes it with a fresh reply allowance. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId } = await requireRole('agent')
    assertWritable(await getEntitlements(supabase, accountId))

    const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null
    if (typeof body?.enabled !== 'boolean') return NextResponse.json({ error: t('instagram.errors.invalidLead') }, { status: 400 })

    const patch = body.enabled
      ? { ai_disabled: false, ai_reply_count: 0, ai_handoff_summary: null, ai_handoff_at: null }
      : { ai_disabled: true }
    const { data, error } = await supabase
      .from('instagram_conversations')
      .update(patch)
      .eq('id', id)
      .eq('account_id', accountId)
      .select('id')
    if (error) {
      console.error('[instagram/conversations ai POST] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    if (!data || data.length === 0) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
