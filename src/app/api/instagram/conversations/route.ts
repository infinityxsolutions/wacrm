import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/instagram/conversations — newest activity first (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('instagram_conversations')
      .select('id, ig_sender_id, sender_username, last_message_at, last_message_preview, last_inbound_at, ai_disabled, ai_handoff_summary')
      .eq('account_id', accountId)
      .order('last_message_at', { ascending: false })
      .limit(100)
    if (error) {
      console.error('[instagram/conversations GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    return NextResponse.json({ conversations: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
