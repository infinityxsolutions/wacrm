import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import type { AiConfig } from '@/lib/ai/types'
import { createPost, type CreatePostArgs, type PostRow } from './create-post'
import { createMediaPost, type CreateMediaPostArgs } from './create-media-post'

/** Geist ships in /public (copied into the production image), so label text renders on a server with no fonts. */
export const LABEL_FONT = path.join(process.cwd(), 'public', 'fonts', 'Geist-Regular.ttf')

/** createPost wired to the real AI provider, usage log and font. */
export function createPostWithDefaults(
  db: SupabaseClient,
  args: Omit<CreatePostArgs, 'config'> & { config: AiConfig },
): Promise<PostRow> {
  return createPost(
    {
      db,
      generate: generateReply,
      fontFile: LABEL_FONT,
      newId: randomUUID,
      // ai_usage_log.conversation_id points at WhatsApp conversations, so it stays null here.
      logUsage: (usage) =>
        logAiUsage(db, {
          accountId: args.accountId,
          conversationId: null,
          mode: 'draft',
          provider: args.config.provider,
          model: args.config.model,
          usage,
          keySource: args.config.keySource,
        }),
    },
    args,
  )
}

/** createMediaPost wired to the real AI provider and usage log. */
export function createMediaPostWithDefaults(
  db: SupabaseClient,
  args: CreateMediaPostArgs,
): Promise<PostRow> {
  return createMediaPost(
    {
      db,
      generate: generateReply,
      newId: randomUUID,
      logUsage: (usage) =>
        logAiUsage(db, {
          accountId: args.accountId,
          conversationId: null,
          mode: 'draft',
          provider: args.config.provider,
          model: args.config.model,
          usage,
          keySource: args.config.keySource,
        }),
    },
    args,
  )
}
