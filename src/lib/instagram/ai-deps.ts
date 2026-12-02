import type { SupabaseClient } from '@supabase/supabase-js'
import { generateReply } from '@/lib/ai/generate'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { logAiUsage } from '@/lib/ai/usage'
import { getEntitlements, remaining } from '@/lib/billing/entitlements'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import type { AiDeps } from './processor'

/**
 * The real AI plumbing for the Instagram webhook: the business's existing AI
 * agent (provider, key, prompt, knowledge base), its plan limits and the
 * shared per-account rate limit. Runs on the service-role client.
 */
export function createInstagramAiDeps(db: SupabaseClient): AiDeps {
  return {
    loadConfig: (accountId) => loadAiConfig(db, accountId),
    allowed: async (accountId, config) => {
      if (!checkRateLimit(`ig-ai:${accountId}`, RATE_LIMITS.aiAutoReplyAccount).success) return false
      const ent = await getEntitlements(db, accountId)
      if (ent && !ent.writable) return false
      // Replies on GrowthXAi's own AI key count against the plan's monthly allowance.
      if (config.keySource === 'platform' && ent && remaining(ent, 'ai_replies_monthly') < 1) return false
      return true
    },
    retrieve: (accountId, config, query) => retrieveKnowledge(db, accountId, config, query),
    generate: generateReply,
    // ai_usage_log.conversation_id points at WhatsApp conversations, so it stays null here.
    logUsage: (args) => logAiUsage(db, { ...args, conversationId: null, mode: 'auto_reply' }),
  }
}
