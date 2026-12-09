import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { platformDb } from '@/lib/platform/admin'
import { POST_COLUMNS, SOCIAL_BUCKET, withUrls, type PostRow } from '@/lib/social/create-post'
import { SocialError, socialErrorResponse } from '@/lib/social/errors'
import { parseCaptionEdit } from '@/lib/social/post-input'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/** PATCH /api/social/posts/[id] (agent+) — edit the caption of a draft or failed post. */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new SocialError('not_found', 404)
    const { supabase, accountId } = await requireRole('agent')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseCaptionEdit(await request.json().catch(() => null))
    if (!parsed.ok) throw new SocialError('invalid')

    const { data, error } = await supabase
      .from('social_posts')
      .update({ caption: parsed.value })
      .eq('id', id)
      .eq('account_id', accountId)
      .in('status', ['draft', 'failed'])
      .select(POST_COLUMNS)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new SocialError('not_editable', 409)
    return NextResponse.json({ post: withUrls(platformDb(), data as unknown as PostRow) })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}

/** DELETE /api/social/posts/[id] (agent+) — remove a draft or failed post and its photos. A published post stays on the network. */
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
      .in('status', ['draft', 'failed'])
      .select('before_path, after_path, composite_path')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new SocialError('not_editable', 409)
    const row = data as { before_path: string; after_path: string; composite_path: string }
    await platformDb().storage.from(SOCIAL_BUCKET).remove([row.before_path, row.after_path, row.composite_path]).catch(() => undefined)
    return NextResponse.json({ success: true })
  } catch (err) {
    return socialErrorResponse(err) ?? toErrorResponse(err)
  }
}
