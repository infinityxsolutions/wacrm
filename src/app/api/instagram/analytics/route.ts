import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getInstagramAnalytics } from '@/lib/instagram/analytics'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/instagram/analytics?days=30 — lead funnel and activity (any member). */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const days = Number(new URL(request.url).searchParams.get('days')) || 30
    return NextResponse.json(await getInstagramAnalytics(supabase, accountId, days))
  } catch (err) {
    if (err instanceof Error && (err.name === 'UnauthorizedError' || err.name === 'ForbiddenError')) return toErrorResponse(err)
    console.error('[instagram/analytics GET] error:', err)
    return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
  }
}
