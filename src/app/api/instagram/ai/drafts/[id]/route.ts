import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { parseDraftDecision } from '@/lib/instagram/drafts'
import { InstagramRouteError, instagramErrorResponse } from '@/lib/instagram/route-errors'
import { sendConversationMessage } from '@/lib/instagram/send-message'
import { platformDb } from '@/lib/platform/admin'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/instagram/ai/drafts/[id] (agent+) — decide an AI draft.
 *   { "action": "send", "text"?: "edited reply" }  or  { "action": "dismiss" }
 * A draft can be decided once: whoever claims it first wins, so two people
 * can never send the same reply twice.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`ig-draft:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const decision = parseDraftDecision(await request.json().catch(() => null))
    if (!decision) return NextResponse.json({ error: t('instagram.errors.emptyMessage') }, { status: 400 })

    const decidedAt = new Date().toISOString()
    // Claim the draft: only a pending one in this business can be decided (RLS scopes it too).
    const { data: claimed, error: claimErr } = await supabase
      .from('instagram_ai_drafts')
      .update({ status: decision.action === 'send' ? 'sent' : 'dismissed', decided_by: userId, decided_at: decidedAt })
      .eq('id', id)
      .eq('account_id', accountId)
      .eq('status', 'pending')
      .select('id, conversation_id, content')
    if (claimErr) throw claimErr
    const draft = ((claimed ?? []) as { id: string; conversation_id: string; content: string }[])[0]
    if (!draft) throw new InstagramRouteError('not_found', 404)
    if (decision.action === 'dismiss') return NextResponse.json({ success: true })

    const text = decision.text ?? draft.content
    try {
      await sendConversationMessage({
        supabase,
        service: platformDb(),
        accountId,
        conversationId: draft.conversation_id,
        text,
        source: text === draft.content ? 'ai' : 'inbox',
        pauseAi: false,
      })
    } catch (err) {
      // Not sent: hand the draft back (or mark it expired when the 24-hour window has closed).
      const expired = err instanceof InstagramRouteError && err.code === 'window_closed'
      const { error: backErr } = await supabase
        .from('instagram_ai_drafts')
        .update({ status: expired ? 'expired' : 'pending', decided_by: null, decided_at: null })
        .eq('id', draft.id)
        .eq('account_id', accountId)
      if (backErr && !expired) {
        // A newer draft already took the pending slot: this one is simply out of date.
        await supabase.from('instagram_ai_drafts').update({ status: 'superseded' }).eq('id', draft.id).eq('account_id', accountId)
      }
      throw err
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
