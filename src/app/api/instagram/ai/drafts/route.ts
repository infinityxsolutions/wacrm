import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/instagram/ai/drafts — replies the AI wrote that are waiting for approval (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('instagram_ai_drafts')
      .select('id, conversation_id, content, created_at')
      .eq('account_id', accountId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) {
      console.error('[instagram/ai/drafts GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    return NextResponse.json({ drafts: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
