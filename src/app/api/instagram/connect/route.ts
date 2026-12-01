import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { createInstagram } from '@/lib/instagram'
import { instagramRedirectUri } from '@/lib/instagram/connection'
import { createOAuthState } from '@/lib/instagram/oauth-state'
import { instagramErrorResponse } from '@/lib/instagram/route-errors'

/** POST /api/instagram/connect (admin+) — returns the Instagram login URL, with a signed state bound to this business and user. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`ig-connect:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const api = createInstagram()
    const secret = process.env.INSTAGRAM_APP_SECRET ?? ''
    const state = createOAuthState({ accountId, userId }, secret)
    return NextResponse.json({ url: api.authorizeUrl(state, instagramRedirectUri(request)) })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
