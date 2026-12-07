import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/** GET /api/facebook-messenger/conversations — newest first, minimal v1 inbox list. */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('messenger_conversations')
      .select('id, sender_name, psid, last_message_at, ai_autoreply_disabled')
      .eq('account_id', accountId)
      .order('last_message_at', { ascending: false })
      .limit(100)
    if (error) throw error
    return NextResponse.json({ conversations: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
