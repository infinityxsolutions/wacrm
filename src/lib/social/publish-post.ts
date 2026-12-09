import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { createInstagram } from '@/lib/instagram'
import { getConnectionWithToken } from '@/lib/instagram/connection'
import { getAccessToken } from '@/lib/instagram/tokens'
import { POST_COLUMNS, publicUrl, type PostRow } from './create-post'
import { SocialError } from './errors'
import type { PostTarget } from './post-input'
import { encodeFailures, type TargetFailure, type TargetResult } from './failures'
import { PublishError, publishToFacebook, publishToInstagram } from './publish'

export { encodeFailures, parseFailures, type TargetFailure, type TargetResult } from './failures'

export interface PublishPostDeps {
  db: SupabaseClient
  publishInstagram: typeof publishToInstagram
  publishFacebook: typeof publishToFacebook
  instagramAccess: (accountId: string) => Promise<{ igUserId: string; token: string } | 'not_connected' | 'token_invalid'>
  facebookAccess: (accountId: string) => Promise<{ pageId: string; token: string } | null>
  now: () => Date
}

/** The real wiring: stored Instagram connection, stored Facebook Page token, real Graph calls. */
export function createPublishDeps(db: SupabaseClient): PublishPostDeps {
  return {
    db,
    publishInstagram: publishToInstagram,
    publishFacebook: publishToFacebook,
    now: () => new Date(),
    instagramAccess: async (accountId) => {
      const conn = await getConnectionWithToken(db, accountId)
      if (!conn || conn.status === 'disconnected') return 'not_connected'
      if (conn.status === 'expired') return 'token_invalid'
      const token = await getAccessToken(db, createInstagram(), conn, { encrypt, decrypt })
      return { igUserId: conn.ig_user_id, token }
    },
    facebookAccess: async (accountId) => {
      const { data, error } = await db
        .from('facebook_leads_config')
        .select('page_id, page_access_token_encrypted')
        .eq('account_id', accountId)
        .eq('is_active', true)
        .maybeSingle()
      if (error) throw error
      const row = data as { page_id: string; page_access_token_encrypted: string } | null
      if (!row) return null
      return { pageId: row.page_id, token: decrypt(row.page_access_token_encrypted) }
    },
  }
}

export interface PublishPostArgs {
  accountId: string
  postId: string
  targets: PostTarget[]
  /** A final caption edit, saved before publishing. */
  caption: string | null
}

/**
 * Publish an approved draft to the chosen networks. A network that already
 * published is skipped, so retrying a partial failure never posts twice.
 */
export async function publishPost(
  deps: PublishPostDeps,
  args: PublishPostArgs,
): Promise<{ post: PostRow; results: TargetResult[] }> {
  const { db } = deps

  // Take the post: draft or failed -> publishing, in one statement, so two taps cannot both publish.
  const { data: locked, error: lockErr } = await db
    .from('social_posts')
    .update({ status: 'publishing', error: null, ...(args.caption ? { caption: args.caption } : {}) })
    .eq('id', args.postId)
    .eq('account_id', args.accountId)
    .in('status', ['draft', 'failed'])
    .select(POST_COLUMNS)
    .maybeSingle()
  if (lockErr) throw lockErr
  if (!locked) {
    const { data: exists } = await db.from('social_posts').select('id').eq('id', args.postId).eq('account_id', args.accountId).maybeSingle()
    throw new SocialError(exists ? 'not_editable' : 'not_found', exists ? 409 : 404)
  }
  const row = locked as PostRow
  if (!row.caption.trim()) {
    await db.from('social_posts').update({ status: 'draft' }).eq('id', row.id)
    throw new SocialError('invalid', 400)
  }

  const imageUrl = publicUrl(db, row.composite_path)
  const results: TargetResult[] = []
  let igMediaId = row.ig_media_id
  let fbPostId = row.fb_post_id

  for (const target of args.targets) {
    if ((target === 'instagram' && igMediaId) || (target === 'facebook' && fbPostId)) {
      results.push({ target, ok: true })
      continue
    }
    try {
      if (target === 'instagram') {
        const access = await deps.instagramAccess(args.accountId)
        if (typeof access === 'string') {
          results.push({ target, ok: false, failure: access })
          continue
        }
        igMediaId = (await deps.publishInstagram({ ...access, imageUrl, caption: row.caption })).mediaId
      } else {
        const access = await deps.facebookAccess(args.accountId)
        if (!access) {
          results.push({ target, ok: false, failure: 'not_connected' })
          continue
        }
        fbPostId = (await deps.publishFacebook({ ...access, imageUrl, caption: row.caption })).postId
      }
      results.push({ target, ok: true })
    } catch (err) {
      const failure: TargetFailure = err instanceof PublishError ? err.failure : 'other'
      console.error(`[social/publish] ${target} failed:`, failure, err instanceof Error ? err.message : err)
      results.push({ target, ok: false, failure })
    }
  }

  const allDone = results.every((r) => r.ok)
  const { data: saved, error: saveErr } = await db
    .from('social_posts')
    .update({
      status: allDone ? 'published' : 'failed',
      targets: args.targets,
      ig_media_id: igMediaId,
      fb_post_id: fbPostId,
      error: encodeFailures(results),
      published_at: allDone ? deps.now().toISOString() : row.published_at,
    })
    .eq('id', row.id)
    .select(POST_COLUMNS)
    .single()
  if (saveErr || !saved) {
    // The posts went out but the row did not update: say so loudly, because a retry could duplicate them.
    console.error('[social/publish] could not record the result for', row.id, saveErr?.message)
    throw new SocialError('save_failed', 500)
  }
  return { post: saved as PostRow, results }
}
