import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { createInstagram } from '@/lib/instagram'
import { MAX_ICE_BREAKERS } from '@/lib/instagram/automation-input'
import { getConnectionWithToken } from '@/lib/instagram/connection'
import { ICE_BREAKER_PREFIX } from '@/lib/instagram/matching'
import { InstagramRouteError, instagramErrorResponse } from '@/lib/instagram/route-errors'
import { getAccessToken } from '@/lib/instagram/tokens'
import { platformDb } from '@/lib/platform/admin'

/**
 * POST /api/instagram/ice-breakers/sync (admin+) — publish the active ice-breaker
 * rules to Instagram as the question buttons on a new chat (up to 4). Run it
 * after adding, removing or switching a rule.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ig-ice-sync:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data, error } = await supabase
      .from('instagram_automations')
      .select('id, trigger_value')
      .eq('account_id', accountId)
      .eq('trigger_source', 'ice_breaker')
      .eq('is_active', true)
      .order('created_at', { ascending: true })
      .limit(MAX_ICE_BREAKERS)
    if (error) throw error

    const service = platformDb()
    const conn = await getConnectionWithToken(service, accountId)
    if (!conn || conn.status !== 'active') throw new InstagramRouteError('not_connected', 409)
    const api = createInstagram()
    const token = await getAccessToken(service, api, conn, { encrypt, decrypt })
    const items = ((data ?? []) as { id: string; trigger_value: string }[]).map((r) => ({
      question: r.trigger_value,
      payload: `${ICE_BREAKER_PREFIX}${r.id}`,
    }))
    const synced = await api.setIceBreakers(token, items)
    return NextResponse.json({ synced, count: items.length })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
