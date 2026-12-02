import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/instagram/ai/actions — what the AI did recently, newest first (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('instagram_ai_actions')
      .select('id, conversation_id, action, detail, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(50)
    if (error) {
      console.error('[instagram/ai/actions GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    const rows = (data ?? []) as { conversation_id: string }[]
    const ids = [...new Set(rows.map((r) => r.conversation_id))]
    const names = new Map<string, string | null>()
    if (ids.length > 0) {
      const { data: convos } = await supabase.from('instagram_conversations').select('id, sender_username').in('id', ids)
      for (const c of (convos ?? []) as { id: string; sender_username: string | null }[]) names.set(c.id, c.sender_username)
    }
    return NextResponse.json({ actions: rows.map((r) => ({ ...r, username: names.get(r.conversation_id) ?? null })) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
