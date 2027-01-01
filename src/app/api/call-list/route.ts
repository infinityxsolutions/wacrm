import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { forgetCallList, loadCallList } from '@/lib/call-list/load'
import { CLOSED, FOLLOW_UP_STATUSES } from '@/lib/call-list/rules'
import { getT } from '@/lib/i18n/translate'
import { platformDb } from '@/lib/platform/admin'

const t = getT('Api')
const KEY = /^(contact|instagram|messenger):([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i
const TABLE: Record<string, string> = { contact: 'contacts', instagram: 'instagram_conversations', messenger: 'messenger_conversations' }

/** GET /api/call-list (any member): who to call, most urgent first. `?urgent=1` returns only what the alert bar needs. */
export async function GET(request: Request) {
  try {
    const { accountId } = await requireRole('viewer')
    const items = await loadCallList(platformDb(), accountId)
    if (new URL(request.url).searchParams.get('urgent') === '1') {
      const urgent = items.filter((i) => i.level === 'urgent')
      return NextResponse.json({ urgent: urgent.length, first: urgent[0] ? { name: urgent[0].name, replyBy: urgent[0].replyBy } : null })
    }
    return NextResponse.json({ items })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/call-list (agent+) `{ key, status?, note? }`: what the team did. A status of null puts the lead back to "to call". */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const body = (await request.json().catch(() => null)) as { key?: unknown; status?: unknown; note?: unknown } | null
    const key = typeof body?.key === 'string' ? KEY.exec(body.key) : null
    if (!key) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })

    const patch: Record<string, unknown> = {}
    if (body!.status === null || (FOLLOW_UP_STATUSES as readonly unknown[]).includes(body!.status)) {
      patch.follow_up_status = body!.status
      patch.follow_up_at = new Date().toISOString()
      patch.follow_up_by = userId
    }
    if (typeof body!.note === 'string') patch.follow_up_note = body!.note.trim().slice(0, 1000) || null
    if (Object.keys(patch).length === 0) return NextResponse.json({ error: t('common.notFound') }, { status: 400 })

    const db = platformDb()
    const kind = key[1]!.toLowerCase()
    const id = key[2]!
    const { data: before, error: readError } = await db
      .from(TABLE[kind]!)
      .select('follow_up_status, follow_up_at')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (readError) throw readError
    if (!before) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { error } = await db.from(TABLE[kind]!).update(patch).eq('id', id).eq('account_id', accountId)
    if (error) throw error

    if ('follow_up_status' in patch) {
      const was = before as { follow_up_status: string | null; follow_up_at: string | null }
      const mine = (fields: Record<string, unknown>) => {
        const q = db.from('nurture_contacts').update(fields).eq('account_id', accountId)
        return kind === 'contact' ? q.eq('contact_id', id) : q.eq('channel', kind).eq('conversation_id', id)
      }
      // Undo only the stop that this list set itself, never one the customer asked for.
      if (was.follow_up_at && CLOSED.has(was.follow_up_status ?? '')) {
        const { error: undoError } = await mine({ opted_out: false, opted_out_at: null }).eq('opted_out_at', was.follow_up_at).is('refusal', null)
        if (undoError) throw undoError
      }
      if (CLOSED.has((patch.follow_up_status as string | null) ?? '')) {
        const { error: stopError } = await mine({ opted_out: true, opted_out_at: patch.follow_up_at }).eq('opted_out', false)
        if (stopError) throw stopError
      }
    }
    forgetCallList(accountId)
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
