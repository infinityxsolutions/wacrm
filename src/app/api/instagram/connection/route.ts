import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { platformDb } from '@/lib/platform/admin'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** DELETE /api/instagram/connection (admin+) — remove the connection and everything stored under it (automations, inbox). */
export async function DELETE() {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ig-disconnect:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const { error } = await platformDb().from('instagram_connections').delete().eq('account_id', accountId)
    if (error) {
      console.error('[instagram/connection DELETE] error:', error)
      return NextResponse.json({ error: t('instagram.errors.saveFailed') }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
