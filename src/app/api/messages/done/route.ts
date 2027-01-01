import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'
import type { ChatChannel } from '@/lib/messages/unified'
import { platformDb } from '@/lib/platform/admin'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const TABLE: Record<ChatChannel, string> = {
  whatsapp: 'conversations',
  instagram: 'instagram_conversations',
  messenger: 'messenger_conversations',
  facebook_comment: 'facebook_comments',
}

/** POST /api/messages/done (agent+) `{ channel, id }`: this chat needs no answer. A new customer message brings it back. */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('agent')
    const body = (await request.json().catch(() => null)) as { channel?: unknown; id?: unknown } | null
    const table = typeof body?.channel === 'string' && Object.hasOwn(TABLE, body.channel) ? TABLE[body.channel as ChatChannel] : null
    if (!table || typeof body?.id !== 'string' || !UUID.test(body.id)) {
      return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    }
    // Service role because members may not update facebook_comments; the account filter keeps it to their business.
    const { data, error } = await platformDb()
      .from(table)
      .update({ handled_at: new Date().toISOString() })
      .eq('id', body.id)
      .eq('account_id', accountId)
      .select('id')
    if (error) throw error
    if (!data?.length) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
