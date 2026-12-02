import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { isLeadStatus } from '@/lib/instagram/lead-status'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/instagram/leads?status= — newest first (any member). */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const status = new URL(request.url).searchParams.get('status')
    let query = supabase
      .from('instagram_leads')
      .select('id, status, name, phone, source, notes, captured_at, contact_id, deal_id, conversation_id')
      .eq('account_id', accountId)
    if (isLeadStatus(status)) query = query.eq('status', status)
    const { data, error } = await query.order('captured_at', { ascending: false }).limit(200)
    if (error) {
      console.error('[instagram/leads GET] error:', error)
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    const leads = (data ?? []) as { conversation_id: string }[]

    // Add each lead's Instagram username for display.
    const ids = [...new Set(leads.map((l) => l.conversation_id))]
    const names = new Map<string, string | null>()
    if (ids.length > 0) {
      const { data: convos } = await supabase.from('instagram_conversations').select('id, sender_username').in('id', ids)
      for (const c of (convos ?? []) as { id: string; sender_username: string | null }[]) names.set(c.id, c.sender_username)
    }
    return NextResponse.json({
      leads: leads.map((l) => ({ ...l, username: names.get(l.conversation_id) ?? null })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
