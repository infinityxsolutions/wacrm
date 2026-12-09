import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { platformDb } from '@/lib/platform/admin'
import { withUrls } from '@/lib/social/create-post'
import { SocialError, socialErrorResponse } from '@/lib/social/errors'
import { parsePublishInput } from '@/lib/social/post-input'
import { createPublishDeps, publishPost } from '@/lib/social/publish-post'

export const maxDuration = 120
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** POST /api/social/posts/[id]/publish (admin+) — `{ targets, caption? }` approves the draft and posts it publicly. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new SocialError('not_found', 404)
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`social-publish:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const parsed = parsePublishInput(await request.json().catch(() => null))
    if (!parsed.ok) throw new SocialError('invalid')

    const db = platformDb()
    const { post, results } = await publishPost(createPublishDeps(db), { accountId, postId: id, ...parsed.value })
    return NextResponse.json({ post: withUrls(db, post), results })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}
