/**
 * Messenger AI auto-reply — v1 scope (see migration 078's header
 * comment): reuses the same provider-agnostic AI layer as WhatsApp and
 * the Plivo voice flow (one AI Agent setup answers every channel), but
 * replies directly rather than going through Instagram's
 * draft-then-approve queue. Simpler, matching what the owner asked for
 * ("whenever someone fills a form... automation system takes care of
 * converting them" — same bar for a Messenger DM: handle it or hand
 * off, don't queue a draft for a human to approve).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadAiConfig } from '@/lib/ai/config'
import { buildSystemPrompt, HANDOFF_SENTINEL } from '@/lib/ai/defaults'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { getEntitlements, remaining } from '@/lib/billing/entitlements'
import type { ChatMessage } from '@/lib/ai/types'
import { MESSENGER_ASK_PHONE } from './lead'

const HISTORY_TURNS = 10

export async function maybeAutoReplyMessenger(args: {
  db: SupabaseClient
  accountId: string
  conversationId: string
  customerText: string
}): Promise<string | null> {
  const { db, accountId, conversationId, customerText } = args

  const config = await loadAiConfig(db, accountId)
  if (!config || !config.autoReplyEnabled) return null

  // Plan limits, as on WhatsApp and Instagram: a read-only account is not answered, and replies
  // made on GrowthXAi's own AI key count against the plan's monthly allowance.
  const ent = await getEntitlements(db, accountId)
  if (ent && !ent.writable) return null
  if (config.keySource === 'platform' && ent && remaining(ent, 'ai_replies_monthly') < 1) return null

  const { data: convo } = await db
    .from('messenger_conversations')
    .select('ai_autoreply_disabled, contact_id')
    .eq('id', conversationId)
    .maybeSingle()
  if (convo?.ai_autoreply_disabled) return null

  const { data: history } = await db
    .from('messenger_messages')
    .select('direction, text')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(HISTORY_TURNS)
  const messages: ChatMessage[] = (history ?? [])
    .reverse()
    .filter((m: { text: string | null }) => m.text)
    .map((m: { direction: string; text: string }) => ({
      role: m.direction === 'inbound' ? 'user' : 'assistant',
      content: m.text,
    }))
  messages.push({ role: 'user', content: customerText })

  const knowledge = await retrieveKnowledge(db, accountId, config, customerText)
  const systemPrompt =
    buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'auto_reply', knowledge }) +
    '\n\nThis conversation is a Facebook Messenger DM, not WhatsApp — keep the same tone and length guidance.' +
    (convo?.contact_id ? '' : `\n${MESSENGER_ASK_PHONE}`)

  const { text, handoff, knowledgeGap, usage } = await generateReply({ config, systemPrompt, messages })

  void logAiUsage(db, {
    accountId,
    conversationId,
    mode: 'auto_reply',
    provider: config.provider,
    model: config.model,
    usage,
    keySource: config.keySource,
  })

  if (knowledgeGap) {
    const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', accountId).single()
    await db.from('ai_knowledge_questions').insert({
      account_id: accountId,
      channel: 'messenger',
      conversation_id: null,
      contact_id: null,
      question: customerText,
    })
    if (account?.owner_user_id) {
      await db.from('notifications').insert({
        account_id: accountId,
        user_id: account.owner_user_id,
        type: 'ai_knowledge_gap',
        conversation_id: null,
        contact_id: null,
        title: 'The AI assistant hit a knowledge gap on Messenger',
        body: customerText,
      })
    }
  }

  if (handoff || !text) {
    await db.from('messenger_conversations').update({ ai_autoreply_disabled: true }).eq('id', conversationId)
    return null
  }

  return text.split(HANDOFF_SENTINEL).join('').trim() || null
}
