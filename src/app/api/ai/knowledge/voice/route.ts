import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertAiQuota, assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { buildKnowledgeEditPrompt, MAX_INSTRUCTION, parseKnowledgeEdit, type KnowledgeDoc } from '@/lib/ai/knowledge-edit'
import { AiError } from '@/lib/ai/types'
import { logAiUsage } from '@/lib/ai/usage'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/knowledge/voice  (admin+)
 *
 * Body: { instruction } — what the owner said.
 * Returns: { proposal } — a changed or new document for the owner to check.
 * Read-only: saving goes through the normal knowledge routes.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const userLimit = checkRateLimit(`ai-kb-voice:${userId}`, RATE_LIMITS.aiDraft)
    if (!userLimit.success) return rateLimitResponse(userLimit)
    const accountLimit = checkRateLimit(`ai-draft-acct:${accountId}`, RATE_LIMITS.aiDraftAccount)
    if (!accountLimit.success) return rateLimitResponse(accountLimit)

    const body = await request.json().catch(() => null)
    const instruction = typeof body?.instruction === 'string' ? body.instruction.trim() : ''
    if (!instruction || instruction.length > MAX_INSTRUCTION) {
      return NextResponse.json({ error: t('ai.knowledge.instructionRequired', { max: MAX_INSTRUCTION }) }, { status: 400 })
    }

    const config = await loadAiConfig(supabase, accountId, { requireActive: false }).catch((err) => {
      console.error('[ai/knowledge/voice] loadAiConfig error:', err)
      throw new AiError(t('ai.storedKeyUndecryptable'), { code: 'key_decrypt_failed', status: 400 })
    })
    if (!config) {
      return NextResponse.json({ error: t('ai.noAgentConfigured'), code: 'ai_not_configured' }, { status: 400 })
    }
    const ent = await getEntitlements(supabase, accountId)
    if (config.keySource === 'platform') assertAiQuota(ent)
    else assertWritable(ent)

    const { data, error } = await supabase
      .from('ai_knowledge_documents')
      .select('id, title, content')
      .eq('account_id', accountId)
      .order('updated_at', { ascending: false })
    if (error) {
      console.error('[ai/knowledge/voice] load error:', error)
      return NextResponse.json({ error: t('ai.knowledge.loadKbFailed') }, { status: 500 })
    }
    const docs = (data ?? []) as KnowledgeDoc[]

    const { text, usage } = await generateReply({
      config,
      systemPrompt: buildKnowledgeEditPrompt(docs),
      messages: [{ role: 'user', content: instruction }],
    })
    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId: null,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
        keySource: config.keySource,
      })
    } catch (logErr) {
      console.error('[ai/knowledge/voice] usage log skipped:', logErr)
    }

    const proposal = parseKnowledgeEdit(text, docs)
    if (!proposal) {
      return NextResponse.json({ error: t('ai.knowledge.instructionUnclear'), code: 'unclear' }, { status: 422 })
    }
    return NextResponse.json({ proposal })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
