import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/**
   * GET /api/ai/knowledge-questions
   *
   * List the account's knowledge-gap questions -- things the AI auto-reply
   * bot couldn't answer from the knowledge base. Any member can view these;
   * answering/dismissing is admin+ (see [id]/route.ts).
   */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
    .from('ai_knowledge_questions')
    .select(
      'id, channel, conversation_id, contact_id, question, status, answer, answered_at, document_id, created_at',
      )
    .eq('account_id', accountId)
    .order('created_at', { ascending: false })
    if (error) {
      console.error('[ai/knowledge-questions GET] error:', error)
      return NextResponse.json(
        { error: 'Failed to load knowledge-gap questions.' },
        { status: 500 },
        )
    }
    return NextResponse.json({ questions: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
