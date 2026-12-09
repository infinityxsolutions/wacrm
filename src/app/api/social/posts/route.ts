import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertAiQuota, assertWritable, getEntitlements, planErrorFromDb } from '@/lib/billing/entitlements'
import { loadAiConfig } from '@/lib/ai/config'
import { platformDb } from '@/lib/platform/admin'
import { POST_COLUMNS, SOCIAL_BUCKET, withUrls, type PostRow } from '@/lib/social/create-post'
import { socialErrorResponse, SocialError } from '@/lib/social/errors'
import { createPostWithDefaults } from '@/lib/social'
import { parsePostInput, validatePhoto } from '@/lib/social/post-input'

export const maxDuration = 120

/** GET /api/social/posts — the business's posts, newest first, and what is connected (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const db = platformDb()
    const [posts, ai, ig, fb, logo] = await Promise.all([
      supabase.from('social_posts').select(POST_COLUMNS).eq('account_id', accountId).order('created_at', { ascending: false }).limit(60),
      loadAiConfig(db, accountId).catch(() => null),
      supabase.from('instagram_connections').select('username, status').eq('account_id', accountId).maybeSingle(),
      supabase.from('facebook_leads_config').select('page_id, is_active').eq('account_id', accountId).maybeSingle(),
      db.storage.from(SOCIAL_BUCKET).list(accountId, { search: 'logo.png', limit: 1 }),
    ])
    if (posts.error) {
      console.error('[social/posts GET] error:', posts.error)
      throw new SocialError('invalid', 500)
    }
    const igRow = ig.data as { username: string; status: string } | null
    const fbRow = fb.data as { page_id: string; is_active: boolean } | null
    return NextResponse.json({
      posts: ((posts.data ?? []) as unknown as PostRow[]).map((row) => withUrls(db, row)),
      ai_ready: !!ai,
      instagram: igRow && igRow.status === 'active' ? { username: igRow.username } : null,
      facebook: fbRow?.is_active ? { page_id: fbRow.page_id } : null,
      has_logo: (logo.data ?? []).some((f) => f.name === 'logo.png'),
    })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}

const fileOf = (form: FormData, key: string): File | null => {
  const v = form.get(key)
  return v instanceof File && v.size > 0 ? v : null
}

/** POST /api/social/posts (agent+, multipart) — before and after photos plus the notes become a draft with an AI caption. */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId, account } = await requireRole('agent')
    const limit = checkRateLimit(`social-post:${userId}`, RATE_LIMITS.socialPost)
    if (!limit.success) return rateLimitResponse(limit)
    const ent = await getEntitlements(supabase, accountId)
    assertWritable(ent)

    const form = await request.formData().catch(() => null)
    if (!form) throw new SocialError('invalid')
    const parsed = parsePostInput(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string')))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error, code: 'invalid', field: parsed.error }, { status: 400 })

    const before = fileOf(form, 'before')
    const after = fileOf(form, 'after')
    const logo = fileOf(form, 'logo')
    for (const f of [before, after]) if (!validatePhoto(f).ok) throw new SocialError('photo_invalid', 422)
    if (logo && !validatePhoto(logo).ok) throw new SocialError('photo_invalid', 422)

    const db = platformDb()
    const config = await loadAiConfig(db, accountId).catch(() => null)
    if (!config) throw new SocialError('ai_not_ready', 409)
    if (config.keySource === 'platform') assertAiQuota(ent)

    const post = await createPostWithDefaults(db, {
      accountId,
      userId,
      input: parsed.value,
      before: Buffer.from(await before!.arrayBuffer()),
      after: Buffer.from(await after!.arrayBuffer()),
      logo: logo ? Buffer.from(await logo.arrayBuffer()) : null,
      config,
      businessName: account.name?.trim() || null,
    })
    return NextResponse.json({ post: withUrls(db, post), has_logo: !!logo || undefined }, { status: 201 })
  } catch (err) {
    const planErr = err && typeof err === 'object' ? planErrorFromDb(err as { message?: string }) : null
    if (planErr) return toErrorResponse(planErr)
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}

