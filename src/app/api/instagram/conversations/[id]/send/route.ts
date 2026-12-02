import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { createInstagram } from '@/lib/instagram'
import { getConnectionWithToken } from '@/lib/instagram/connection'
import { InstagramRouteError, instagramErrorResponse } from '@/lib/instagram/route-errors'
import { getAccessToken } from '@/lib/instagram/tokens'
import { platformDb } from '@/lib/platform/admin'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WINDOW_MS = 24 * 60 * 60 * 1000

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

    // RLS scopes this to the caller's own business.
    const { data: convo, error: convoErr } = await supabase
      .from('instagram_conversations')
      .select('id, ig_sender_id, last_inbound_at')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (convoErr) throw convoErr
    const c = convo as { id: string; ig_sender_id: string; last_inbound_at: string | null } | null
    if (!c) throw new InstagramRouteError('not_found', 404)
    if (!c.last_inbound_at || Date.now() - new Date(c.last_inbound_at).getTime() > WINDOW_MS) {
      throw new InstagramRouteError('window_closed', 409)
    }

    const service = platformDb()
    const conn = await getConnectionWithToken(service, accountId)
    if (!conn || conn.status === 'disconnected') throw new InstagramRouteError('not_connected', 409)
    if (conn.status === 'expired') throw new InstagramRouteError('token_expired', 409)

    const api = createInstagram()
    const token = await getAccessToken(service, api, conn, { encrypt, decrypt })
    const sent = await api.sendDm(token, { id: c.ig_sender_id }, text)
    if (!sent.ok) {
      if (sent.failure === 'token_invalid') {
        await service.from('instagram_connections').update({ status: 'expired' }).eq('id', conn.id)
        throw new InstagramRouteError('token_expired', 409)
      }
      if (sent.failure === 'window_closed') throw new InstagramRouteError('window_closed', 409)
      console.error('[instagram/send] provider error:', sent.error)
      throw new InstagramRouteError('send_failed', 502)
    }

    await supabase.from('instagram_messages').insert({
      account_id: accountId,
      conversation_id: c.id,
      direction: 'out',
      source: 'inbox',
      content: text,
      ig_message_id: sent.id ?? null,
    })
    await supabase
      .from('instagram_conversations')
      .update({ last_message_at: new Date().toISOString(), last_message_preview: text.slice(0, 140), ai_disabled: true })
      .eq('id', c.id)
    return NextResponse.json({ success: true })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
