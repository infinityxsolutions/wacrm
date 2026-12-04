import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import { ingestDocument } from '@/lib/ai/knowledge'

type Params = { params: Promise<{ id: string }> }

/**
   * POST /api/ai/knowledge-questions/[id] (admin+)
   *
   * Answer or dismiss one knowledge-gap question.
   *   - action: 'answer' -- requires `answer`. Folds the Q&A into the
   *     knowledge base as a new document (ingested the same way manual
   *     KB entries are), then marks the question answered.
   *   - action: 'dismiss' -- marks it dismissed with no document created,
   *     e.g. the question was off-topic or a duplicate.
   */
export async function POST(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ai-kb-q:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

  const { id } = await params
    const body = await request.json().catch(() => null)
    const action = body?.action === 'dismiss' ? 'dismiss' : 'answer'

  const { data: question, error: loadError } = await supabase
    .from('ai_knowledge_questions')
    .select('id, question, status')
    .eq('account_id', accountId)
    .eq('id', id)
    .maybeSingle()
    if (loadError) {
      console.error('[ai/knowledge-questions/[id] POST] load error:', loadError)
      return NextResponse.json({ error: 'Failed to load the question.' }, { status: 500 })
    }
    if (!question) return NextResponse.json({ error: 'Question not found.' }, { status: 404 })
    if (question.status !== 'pending') {
      return NextResponse.json({ error: 'This question was already handled.' }, { status: 400 })
    }

  if (action === 'dismiss') {
    const { error } = await supabase
    .from('ai_knowledge_questions')
    .update({ status: 'dismissed', answered_by: userId, answered_at: new Date().toISOString() })
    .eq('id', id)
    if (error) {
      console.error('[ai/knowledge-questions/[id] POST] dismiss error:', error)
      return NextResponse.json({ error: 'Failed to dismiss the question.' }, { status: 500 })
    }
    return NextResponse.json({ success: true, status: 'dismissed' })
  }

  const answer = typeof body?.answer === 'string' ? body.answer.trim() : ''
    if (!answer) {
      return NextResponse.json({ error: 'An answer is required.' }, { status: 400 })
    }

  const content = `Q: ${question.question}\n\nA: ${answer}`
    const { data: doc, error: docError } = await supabase
    .from('ai_knowledge_documents')
    .insert({
      account_id: accountId,
      created_by: userId,
      title: question.question.slice(0, 120),
      content,
    })
    .select('id')
    .single()
    if (docError || !doc) {
      console.error('[ai/knowledge-questions/[id] POST] doc insert error:', docError)
      return NextResponse.json({ error: 'Failed to save the answer.' }, { status: 500 })
    }

  const { key: embeddingsApiKey } = await loadEmbeddingsKey(supabase, accountId)
    try {
      await ingestDocument(supabase, accountId, { embeddingsApiKey }, doc.id, content)
    } catch (err) {
      // The document is saved either way -- indexing can be retried later
    // via the regular knowledge-base reindex action.
    console.error('[ai/knowledge-questions/[id] POST] ingest error:', err)
    }

  const { error: updateError } = await supabase
    .from('ai_knowledge_questions')
    .update({
      status: 'answered',
      answer,
      answered_by: userId,
      answered_at: new Date().toISOString(),
      document_id: doc.id,
    })
    .eq('id', id)
    if (updateError) {
      console.error('[ai/knowledge-questions/[id] POST] update error:', updateError)
      return NextResponse.json({ error: 'Saved the answer but failed to update the question.' }, { status: 500 })
    }

  return NextResponse.json({ success: true, status: 'answered', document_id: doc.id })
  } catch (err) {
    return toErrorResponse(err)
  }
}
