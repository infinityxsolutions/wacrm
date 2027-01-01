import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { assertAiQuota, assertWritable, getEntitlements, planErrorFromDb } from '@/lib/billing/entitlements'
import { loadAiConfig } from '@/lib/ai/config'
import { platformDb } from '@/lib/platform/admin'
import { SOCIAL_BUCKET, withPostColumns, withUrls, type PostRow } from '@/lib/social/create-post'
import { socialErrorResponse, SocialError } from '@/lib/social/errors'
import { createMediaPostWithDefaults, createPostWithDefaults } from '@/lib/social'
import { MAX_CAROUSEL_PHOTOS } from '@/lib/social/kinds'
import { parseMediaInput, parsePostInput, validatePhoto } from '@/lib/social/post-input'

export const maxDuration = 120

/** GET /api/social/posts — the business's posts, newest first, and what is connected (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const db = platformDb()
    const [posts, ai, ig, fb, logo] = await Promise.all([
      withPostColumns((columns) => supabase.from('social_posts').select(columns).eq('account_id', accountId).order('created_at', { ascending: false }).limit(60)),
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

type Ctx = Pick<Awaited<ReturnType<typeof requireRole>>, 'supabase' | 'accountId' | 'userId' | 'account'> & { ent: Awaited<ReturnType<typeof getEntitlements>> }

/** A photo or carousel post: one to ten photos at the chosen size, and a topic. */
async function createMedia(form: FormData, ctx: Ctx) {
  const parsed = parseMediaInput(Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === 'string')))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error, code: 'invalid', field: parsed.error }, { status: 400 })

  const files = form.getAll('photos').filter((v): v is File => v instanceof File && v.size > 0)
  if (files.length < 1 || files.length > MAX_CAROUSEL_PHOTOS) throw new SocialError('invalid')
  for (const f of files) if (!validatePhoto(f).ok) throw new SocialError('photo_invalid', 422)

  const db = platformDb()
  const config = await loadAiConfig(db, ctx.accountId).catch(() => null)
  if (!config) throw new SocialError('ai_not_ready', 409)
  if (config.keySource === 'platform') assertAiQuota(ctx.ent)

  const post = await createMediaPostWithDefaults(db, {
    accountId: ctx.accountId,
    userId: ctx.userId,
    input: parsed.value,
    photos: await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer()))),
    config,
    businessName: ctx.account.name?.trim() || null,
  })
  return NextResponse.json({ post: withUrls(db, post) }, { status: 201 })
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
    if (form.get('mode') === 'media') return await createMedia(form, { supabase, accountId, userId, account, ent })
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

