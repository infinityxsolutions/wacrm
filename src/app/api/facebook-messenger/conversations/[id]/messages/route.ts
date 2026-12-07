import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { id } = await params
    // Ownership check via the join condition, not a separate lookup —
    // RLS on messenger_messages already scopes by account_id, but the
    // explicit .eq keeps this route's intent self-evident.
    const { data, error } = await supabase
      .from('messenger_messages')
      .select('id, direction, sender_type, text, created_at')
      .eq('conversation_id', id)
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
      .limit(200)
    if (error) throw error
    return NextResponse.json({ messages: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
