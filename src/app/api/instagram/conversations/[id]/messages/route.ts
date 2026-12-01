import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/instagram/conversations/[id]/messages — oldest first (any member). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('instagram_messages')
      .select('id, direction, source, content, created_at')
      .eq('account_id', accountId)
      .eq('conversation_id', id)
      .order('created_at', { ascending: true })
      .limit(500)
    if (error) {
      console.error('[instagram/messages GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    return NextResponse.json({ messages: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
