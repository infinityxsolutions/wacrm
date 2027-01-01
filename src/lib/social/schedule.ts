import type { SupabaseClient } from '@supabase/supabase-js'
import { isAiPaused } from '@/lib/ai-controls/controls'
import { POST_COLUMNS, isMissingColumn, normalizePost, type PostRow } from './create-post'
import { SocialError } from './errors'
import { encodeFailures } from './failures'
import type { PostTarget } from './post-input'
import { publishPost, type PublishPostDeps } from './publish-post'

/** A scheduled post older than this is not published late: "Offer ends today" a week on would be wrong. */
export const MAX_LATE_MS = 6 * 60 * 60 * 1000
export const MAX_DUE_PER_RUN = 10
/** Rows looked at per run; more than we publish, so one paused business cannot hide everyone else's posts. */
const SCAN_LIMIT = 50

export interface ScheduleArgs {
  accountId: string
  postId: string
  targets: PostTarget[]
  scheduledAt: string
  /** A final caption edit saved with the schedule. */
  caption: string | null
}

/** Put a draft (or a failed post) on the calendar. It is published by the cron at that time. */
export async function schedulePost(db: SupabaseClient, args: ScheduleArgs): Promise<PostRow> {
  const { data, error } = await db
    .from('social_posts')
    .update({
      status: 'scheduled',
      scheduled_at: args.scheduledAt,
      targets: args.targets,
      error: null,
      ...(args.caption ? { caption: args.caption } : {}),
    })
    .eq('id', args.postId)
    .eq('account_id', args.accountId)
    .in('status', ['draft', 'failed', 'scheduled'])
    .select(POST_COLUMNS)
    .maybeSingle()
  if (error) {
    if (isMissingColumn(error)) throw new SocialError('update_needed', 503)
    throw error
  }
  if (!data) {
    const { data: exists } = await db.from('social_posts').select('id').eq('id', args.postId).eq('account_id', args.accountId).maybeSingle()
    throw new SocialError(exists ? 'not_editable' : 'not_found', exists ? 409 : 404)
  }
  return normalizePost(data as unknown as PostRow)
}

/** Take a scheduled post off the calendar and back to a draft. */
export async function unschedulePost(db: SupabaseClient, args: { accountId: string; postId: string }): Promise<PostRow> {
  const { data, error } = await db
    .from('social_posts')
    .update({ status: 'draft', scheduled_at: null })
    .eq('id', args.postId)
    .eq('account_id', args.accountId)
    .eq('status', 'scheduled')
    .select(POST_COLUMNS)
    .maybeSingle()
  if (error) {
    if (isMissingColumn(error)) throw new SocialError('update_needed', 503)
    throw error
  }
  if (!data) throw new SocialError('not_editable', 409)
  return normalizePost(data as unknown as PostRow)
}

export interface DueRunResult {
  published: number
  failed: number
  missed: number
  /** Left scheduled because the business has the AI paused. */
  held: number
}

/**
 * Publish the scheduled posts that are due. Runs inside the nurture cron. Never throws for
 * one bad post; a business with the pause switch on keeps its posts scheduled; a post more than
 * six hours late is marked missed instead of going out stale.
 */
export async function runDueSocialPosts(args: { db: SupabaseClient; deps: PublishPostDeps; now?: Date }): Promise<DueRunResult> {
  const { db, deps } = args
  const now = args.now ?? new Date()
  const result: DueRunResult = { published: 0, failed: 0, missed: 0, held: 0 }

  const { data, error } = await db
    .from('social_posts')
    .select('id, account_id, targets, scheduled_at')
    .eq('status', 'scheduled')
    .lte('scheduled_at', now.toISOString())
    .order('scheduled_at', { ascending: true })
    .limit(SCAN_LIMIT)
  // Before migration 127 there is no scheduling: nothing to do, and nothing to report as broken.
  if (isMissingColumn(error)) return result
  if (error) throw error

  const paused = new Map<string, boolean>()
  let attempted = 0
  for (const due of (data ?? []) as { id: string; account_id: string; targets: string[]; scheduled_at: string }[]) {
    if (attempted >= MAX_DUE_PER_RUN) break
    if (!paused.has(due.account_id)) paused.set(due.account_id, await isAiPaused(db, due.account_id).catch(() => true))
    if (paused.get(due.account_id)) {
      result.held++
      continue
    }
    const targets = due.targets.filter((t): t is PostTarget => t === 'instagram' || t === 'facebook')
    if (targets.length === 0) continue

    if (now.getTime() - new Date(due.scheduled_at).getTime() > MAX_LATE_MS) {
      await db
        .from('social_posts')
        .update({ status: 'failed', error: encodeFailures(targets.map((target) => ({ target, ok: false, failure: 'missed' as const }))) })
        .eq('id', due.id)
        .eq('status', 'scheduled')
      result.missed++
      continue
    }

    attempted++
    try {
      const { post } = await publishPost(deps, { accountId: due.account_id, postId: due.id, targets, caption: null, dueBy: now.toISOString() })
      if (post.status === 'published') result.published++
      else result.failed++
    } catch (err) {
      // Someone unscheduled or moved it at the same moment, or the row could not be saved. Log and go on.
      console.error('[social/schedule] could not publish', due.id, err instanceof Error ? err.message : err)
      result.failed++
    }
  }
  return result
}
