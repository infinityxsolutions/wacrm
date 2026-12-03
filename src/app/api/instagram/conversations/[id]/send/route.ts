import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { instagramErrorResponse } from '@/lib/instagram/route-errors'
import { sendConversationMessage } from '@/lib/instagram/send-message'
import { platformDb } from '@/lib/platform/admin'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** POST /api/instagram/conversations/[id]/send (agent+) — reply by hand. Instagram allows this only within 24 hours of the customer's last message. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId, userId } = await requireRole('agent')
    const limit = checkRateLimit(`ig-send:${userId}`, RATE_LIMITS.send)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const body = (await request.json().catch(() => null)) as { text?: unknown } | null
    const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 1000) : ''
    if (!text) return NextResponse.json({ error: t('instagram.errors.emptyMessage') }, { status: 400 })

    // A person replying by hand takes the chat over from the AI.
    await sendConversationMessage({ supabase, service: platformDb(), accountId, conversationId: id, text, source: 'inbox', pauseAi: true })
    return NextResponse.json({ success: true })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}

