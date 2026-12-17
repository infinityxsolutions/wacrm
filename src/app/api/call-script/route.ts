import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'

/**
 * Read-only "what do I say" feed for a MANUAL call — an agent dialing
 * or picking up a call themselves rather than letting the AI voice
 * agent run it (src/lib/plivo/ai-voice.ts handles that case already).
 * Surfaces the account's own business context plus the closest-matching
 * knowledge-base passages (call scripts, pricing, objection handling)
 * so the agent has a pitch on screen to read from and adapt live,
 * instead of the AI speaking for them. Never generates new text and
 * never touches the call itself — purely a prompt/knowledge lookup.
 */
export async function GET() {
  try {
    const { accountId, supabase } = await requireRole('agent')

    // requireActive:false — an agent should still see their prepared
    // business context/knowledge base even if the AI auto-reply/voice
    // agent toggle itself is off, since a manual call doesn't need it on.
    const config = await loadAiConfig(supabase, accountId, { requireActive: false })
    if (!config) {
      return NextResponse.json({ businessContext: null, scriptPassages: [] })
    }

    const scriptPassages = await retrieveKnowledge(
      supabase,
      accountId,
      config,
      'call script sales pitch opening greeting qualifying questions objections pricing',
      6,
    )

    return NextResponse.json({
      businessContext: config.systemPrompt?.trim() || null,
      scriptPassages,
    })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[call-script GET]', err)
    return NextResponse.json({ error: 'Failed to load call script' }, { status: 500 })
  }
}
