import { loadAiConfig } from '@/lib/ai/config'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { generateReply } from '@/lib/ai/generate'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { logAiUsage } from '@/lib/ai/usage'
import { findCommentsAccountByPageId, supabaseAdmin } from '@/lib/facebook-leads/config'
import { PUBLIC_COMMENT_RULES, type FeedValue } from './comment'
import { processFeedComment, type CommentOutcome } from './process'
import { replyToFacebookComment } from './send'

/**
 * Called by the Page webhooks for every `feed` change. Does nothing unless the Page is connected and
 * the owner switched AI comment replies on. Shared by both Page webhook routes: whichever one Meta is
 * pointed at receives the comments, and the unique comment id makes a double delivery harmless.
 */
export async function handleFeedChange(pageId: string, value: FeedValue): Promise<CommentOutcome> {
  if (value?.item !== 'comment') return 'ignored'
  const lookup = await findCommentsAccountByPageId(pageId)
  if (!lookup) return 'ignored'
  const db = supabaseAdmin()

  return processFeedComment(
    {
      db,
      accountId: lookup.accountId,
      pageId,
      generate: async (comment) => {
        const config = await loadAiConfig(db, lookup.accountId)
        if (!config || !config.autoReplyEnabled) return null
        const knowledge = await retrieveKnowledge(db, lookup.accountId, config, comment)
        const systemPrompt = `${buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'auto_reply', knowledge })}\n\n${PUBLIC_COMMENT_RULES}`
        const { text, handoff, usage } = await generateReply({ config, systemPrompt, messages: [{ role: 'user', content: comment }] })
        void logAiUsage(db, {
          accountId: lookup.accountId,
          conversationId: null,
          mode: 'auto_reply',
          provider: config.provider,
          model: config.model,
          usage,
          keySource: config.keySource,
        })
        return { text: text.trim(), handoff: handoff || !text.trim() }
      },
      post: async (commentId, text) => {
        await replyToFacebookComment({ pageAccessToken: lookup.pageAccessToken, commentId, text })
      },
    },
    value,
  )
}
