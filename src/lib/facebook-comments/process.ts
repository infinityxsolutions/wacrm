import type { SupabaseClient } from '@supabase/supabase-js'
import { isAiPaused, logAiActivity } from '@/lib/ai-controls/controls'
import { commentReplyCap } from '@/lib/billing/caps'
import { getEntitlements } from '@/lib/billing/entitlements'
import { checkPublicReply, parseFeedComment, type FeedValue } from './comment'

// ============================================================
// One Facebook Page comment, start to finish:
//   skip what is not worth answering -> claim the comment (a redelivered webhook never
//   replies twice) -> respect the pause switch and an hourly cap -> ask the AI for a short public
//   reply -> check it is safe to post in public -> post it -> record what happened.
// Every outcome is written to `facebook_comments` and the AI activity feed. Nothing throws into
// the webhook: Meta must always get a fast 200.
// ============================================================

/** Most public AI replies one account may post in an hour: a stray storm of comments cannot flood a Page. */
export const HOURLY_REPLY_CAP = 30

export interface CommentAiResult {
  text: string
  /** The AI decided a person should look at this one instead. */
  handoff: boolean
}

export interface CommentDeps {
  db: SupabaseClient
  accountId: string
  pageId: string
  now?: () => Date
  /** Writes the public reply, or hands over. Returns null when no AI is set up. */
  generate: (comment: string) => Promise<CommentAiResult | null>
  /** Posts the reply under the comment. Throws on failure. */
  post: (commentId: string, text: string) => Promise<void>
}

/**
 * Tells the account owner a public comment needs a person. A failure here is only logged: the comment
 * is already recorded as held, and the AI control feed has the same entry.
 */
async function notifyOwner(deps: CommentDeps, commenterName: string | null, message: string, why: string): Promise<void> {
  try {
    const { data: account } = await deps.db.from('accounts').select('owner_user_id').eq('id', deps.accountId).maybeSingle()
    const ownerId = (account as { owner_user_id?: string | null } | null)?.owner_user_id
    if (!ownerId) return
    const who = commenterName?.trim() || 'Someone'
    const { error } = await deps.db.from('notifications').insert({
      account_id: deps.accountId,
      user_id: ownerId,
      type: 'comment_handoff',
      conversation_id: null,
      contact_id: null,
      title: 'A Facebook comment needs a person',
      body: `${who} commented: "${message.slice(0, 200)}" - ${why}`.slice(0, 500),
    })
    if (error) console.error('[facebook-comments] could not notify the owner:', error.message)
  } catch (err) {
    console.error('[facebook-comments] could not notify the owner:', err instanceof Error ? err.message : err)
  }
}

export type CommentOutcome = 'replied' | 'held' | 'skipped' | 'failed' | 'duplicate' | 'ignored'

async function finish(deps: CommentDeps, commentId: string, status: 'replied' | 'held' | 'skipped' | 'failed', detail: string, replyText = ''): Promise<void> {
  const { error } = await deps.db
    .from('facebook_comments')
    .update({ status, detail: detail.slice(0, 300), reply_text: replyText.slice(0, 500) })
    .eq('comment_id', commentId)
  if (error) console.error('[facebook-comments] could not record the outcome:', error.message)
}

export async function processFeedComment(deps: CommentDeps, value: FeedValue): Promise<CommentOutcome> {
  const parsed = parseFeedComment(deps.pageId, value)
  if (!parsed.ok) return 'ignored'
  const c = parsed.comment
  const now = deps.now?.() ?? new Date()

  const claimed = await deps.db.from('facebook_comments').insert({
    account_id: deps.accountId,
    page_id: deps.pageId,
    comment_id: c.commentId,
    post_id: c.postId,
    commenter_id: c.commenterId,
    commenter_name: c.commenterName,
    message: c.message,
  })
  if (claimed.error) {
    if (claimed.error.code === '23505') return 'duplicate'
    console.error('[facebook-comments] could not record the comment:', claimed.error.message)
    return 'failed'
  }

  const log = (kind: 'reply' | 'handoff' | 'blocked', detail: string) =>
    logAiActivity(deps.db, { accountId: deps.accountId, channel: 'facebook', kind, detail })

  try {
    if (await isAiPaused(deps.db, deps.accountId)) {
      await finish(deps, c.commentId, 'skipped', 'The AI is paused')
      await log('blocked', 'Comment not answered: the AI is paused')
      return 'skipped'
    }

    const since = new Date(now.getTime() - 60 * 60_000).toISOString()
    const { data: recent } = await deps.db
      .from('facebook_comments')
      .select('id')
      .eq('account_id', deps.accountId)
      .eq('status', 'replied')
      .gte('created_at', since)
      .limit(HOURLY_REPLY_CAP)
    if (Array.isArray(recent) && recent.length >= HOURLY_REPLY_CAP) {
      await finish(deps, c.commentId, 'held', 'Hourly limit of public replies reached')
      await log('blocked', 'Comment held: hourly limit of public replies reached')
      return 'held'
    }

    // The plan: a read-only account answers nothing, and public replies have their own monthly cap.
    const ent = await getEntitlements(deps.db, deps.accountId)
    if (ent && !ent.writable) {
      await finish(deps, c.commentId, 'skipped', 'The account is read-only')
      return 'skipped'
    }
    const cap = commentReplyCap(ent)
    if (Number.isFinite(cap)) {
      const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
      const { data: monthly } = await deps.db
        .from('facebook_comments')
        .select('id')
        .eq('account_id', deps.accountId)
        .eq('status', 'replied')
        .gte('created_at', monthStart)
        .limit(cap + 1)
      if (Array.isArray(monthly) && monthly.length >= cap) {
        await finish(deps, c.commentId, 'held', "This month's public comment replies for the plan are used up")
        await log('blocked', "Comment held: this month's comment-reply allowance is used up")
        return 'held'
      }
    }

    const ai = await deps.generate(c.message)
    if (!ai) {
      await finish(deps, c.commentId, 'skipped', 'The AI agent is not set up')
      return 'skipped'
    }
    if (ai.handoff) {
      await finish(deps, c.commentId, 'held', 'The AI handed this comment to a person')
      await log('handoff', `Comment needs a person: ${c.message}`.slice(0, 300))
      await notifyOwner(deps, c.commenterName, c.message, 'the AI handed it to a person.')
      return 'held'
    }
    const safe = checkPublicReply(ai.text)
    if (!safe.ok) {
      await finish(deps, c.commentId, 'held', `Not posted: ${safe.reason}`)
      await log('blocked', `Reply held back: ${safe.reason}`)
      await notifyOwner(deps, c.commenterName, c.message, `no public reply was posted (${safe.reason}).`)
      return 'held'
    }

    try {
      await deps.post(c.commentId, safe.text)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'post failed'
      await finish(deps, c.commentId, 'failed', `Facebook refused the reply: ${message}`)
      await log('blocked', `Reply could not be posted: ${message}`)
      return 'failed'
    }
    await finish(deps, c.commentId, 'replied', '', safe.text)
    await log('reply', `Replied publicly: ${safe.text}`)
    return 'replied'
  } catch (err) {
    console.error('[facebook-comments] failed:', err instanceof Error ? err.message : err)
    await finish(deps, c.commentId, 'failed', 'Unexpected error')
    return 'failed'
  }
}
