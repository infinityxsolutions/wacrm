import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { platformDb } from '@/lib/platform/admin'
import { connectedNetworks } from '@/lib/social/connections'
import { withUrls } from '@/lib/social/create-post'
import { SocialError, socialErrorResponse } from '@/lib/social/errors'
import { parseScheduleInput } from '@/lib/social/post-input'
import { schedulePost, unschedulePost } from '@/lib/social/schedule'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/** POST /api/social/posts/[id]/schedule (admin+) — `{ targets, scheduled_at, caption? }` puts the post on the calendar. */
export async function POST(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new SocialError('not_found', 404)
    const { supabase, accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`social-publish:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    assertWritable(await getEntitlements(supabase, accountId))

    const body = await request.json().catch(() => null)
    const parsed = parseScheduleInput(body)
    if (!parsed.ok) throw new SocialError(parsed.error.startsWith('scheduled') ? 'schedule_invalid' : 'invalid')
    const rawCaption = body && typeof body === 'object' ? (body as { caption?: unknown }).caption : undefined
    const caption = typeof rawCaption === 'string' && rawCaption.trim() ? rawCaption.trim().slice(0, 2200) : null

    // Refuse a network that is not connected now, instead of failing silently at the scheduled time.
    const connected = await connectedNetworks(supabase, accountId)
    if (parsed.value.targets.some((t) => !connected[t])) throw new SocialError('not_connected', 409)

    const db = platformDb()
    const post = await schedulePost(db, { accountId, postId: id, targets: parsed.value.targets, scheduledAt: parsed.value.scheduledAt, caption })
    return NextResponse.json({ post: withUrls(db, post) })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}

/** DELETE /api/social/posts/[id]/schedule (admin+) — take the post off the calendar; it goes back to a draft. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new SocialError('not_found', 404)
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const db = platformDb()
    const post = await unschedulePost(db, { accountId, postId: id })
    return NextResponse.json({ post: withUrls(db, post) })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}
