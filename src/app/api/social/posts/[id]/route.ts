import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { platformDb } from '@/lib/platform/admin'
import { SOCIAL_BUCKET, postFilePaths, withPostColumns, withUrls, type PostRow } from '@/lib/social/create-post'
import { SocialError, socialErrorResponse } from '@/lib/social/errors'
import { parsePostEdit } from '@/lib/social/post-input'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/** PATCH /api/social/posts/[id] (agent+) — edit the words of a draft, failed or scheduled post: caption, hashtags, Facebook caption. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new SocialError('not_found', 404)
    const { supabase, accountId } = await requireRole('agent')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parsePostEdit(await request.json().catch(() => null))
    if (!parsed.ok) throw new SocialError('invalid')

    const change: Record<string, string> = {}
    if (parsed.value.caption !== undefined) change.caption = parsed.value.caption
    if (parsed.value.hashtags !== undefined) change.hashtags = parsed.value.hashtags
    if (parsed.value.fbCaption !== undefined) change.fb_caption = parsed.value.fbCaption

    const { data, error } = await withPostColumns((columns) =>
      supabase.from('social_posts').update(change).eq('id', id).eq('account_id', accountId).in('status', ['draft', 'failed', 'scheduled']).select(columns).maybeSingle(),
    )
    // Hashtags and the Facebook caption exist only after migration 127.
    if (error && error.code === '42703') throw new SocialError('update_needed', 503)
    if (error) throw error
    if (!data) throw new SocialError('not_editable', 409)
    return NextResponse.json({ post: withUrls(platformDb(), data as unknown as PostRow) })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}

/** DELETE /api/social/posts/[id] (agent+) — remove a draft, failed or scheduled post and its photos. A published post stays on the network. */
export async function DELETE(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new SocialError('not_found', 404)
    const { supabase, accountId } = await requireRole('agent')
    assertWritable(await getEntitlements(supabase, accountId))

    const { data, error } = await supabase
      .from('social_posts')
      .delete()
      .eq('id', id)
      .eq('account_id', accountId)
      .in('status', ['draft', 'failed', 'scheduled'])
      .select('before_path, after_path, composite_path, media_paths')
      .maybeSingle()
    // Before migration 127 there is no media_paths column: delete again, asking only for the old ones.
    if (error && error.code === '42703') {
      const retry = await supabase
        .from('social_posts')
        .delete()
        .eq('id', id)
        .eq('account_id', accountId)
        .in('status', ['draft', 'failed'])
        .select('before_path, after_path, composite_path')
        .maybeSingle()
      if (retry.error) throw retry.error
      if (!retry.data) throw new SocialError('not_editable', 409)
      await platformDb().storage.from(SOCIAL_BUCKET).remove(postFilePaths({ ...(retry.data as { before_path: string; after_path: string; composite_path: string }), media_paths: [] })).catch(() => undefined)
      return NextResponse.json({ success: true })
    }
    if (error) throw error
    if (!data) throw new SocialError('not_editable', 409)
    await platformDb().storage.from(SOCIAL_BUCKET).remove(postFilePaths(data as unknown as PostRow)).catch(() => undefined)
    return NextResponse.json({ success: true })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}
