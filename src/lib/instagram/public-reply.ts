import type { SupabaseClient } from '@supabase/supabase-js'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { commentReplyCap } from '@/lib/billing/caps'
import { getEntitlements } from '@/lib/billing/entitlements'
import { checkPublicReply, PUBLIC_COMMENT_RULES } from '@/lib/facebook-comments/comment'
import { HOURLY_REPLY_CAP } from '@/lib/facebook-comments/process'
import type { AiDeps } from './processor'

// ============================================================
// An AI-written PUBLIC reply under an Instagram comment, for comments that no automation rule
// answers. It follows the same rules as Facebook: a short, friendly line that moves the detail to a
// private message, never a price, phone number, link or e-mail address. The private AI answer is
// sent separately by the caller, so a held-back or skipped public reply never loses the lead.
// ============================================================

/** Stored in front of every AI public reply, so they can be told apart from rule-based ones and counted. */
export const AI_PUBLIC_REPLY_PREFIX = '↩ AI public reply: '

export type PublicReplyDraft = { ok: true; text: string } | { ok: false; reason: string; blocked: boolean }

async function countSince(db: SupabaseClient, accountId: string, since: string, limit: number): Promise<number> {
  const { data } = await db
    .from('instagram_messages')
    .select('id')
    .eq('account_id', accountId)
    .eq('direction', 'out')
    .like('content', `${AI_PUBLIC_REPLY_PREFIX}%`)
    .gte('created_at', since)
    .limit(limit)
  return Array.isArray(data) ? data.length : 0
}

async function facebookRepliesSince(db: SupabaseClient, accountId: string, since: string, limit: number): Promise<number> {
  const { data } = await db
    .from('facebook_comments')
    .select('id')
    .eq('account_id', accountId)
    .eq('status', 'replied')
    .gte('created_at', since)
    .limit(limit)
  return Array.isArray(data) ? data.length : 0
}

/**
 * Writes the public reply, or says why not. `blocked` marks a reply the safety check refused, which
 * is worth showing to the owner; every other reason is routine (no AI agent, plan limit, hand-over).
 */
export async function draftPublicReply(args: {
  db: SupabaseClient
  ai: AiDeps
  accountId: string
  comment: string
  now: Date
}): Promise<PublicReplyDraft> {
  const { db, ai, accountId, comment, now } = args
  const config = await ai.loadConfig(accountId)
  if (!config || !config.isActive) return { ok: false, reason: 'the AI agent is not set up', blocked: false }
  if (!(await ai.allowed(accountId, config))) return { ok: false, reason: 'the plan or rate limit does not allow it', blocked: false }

  const hourAgo = new Date(now.getTime() - 60 * 60_000).toISOString()
  if ((await countSince(db, accountId, hourAgo, HOURLY_REPLY_CAP)) >= HOURLY_REPLY_CAP) {
    return { ok: false, reason: 'the hourly limit of public replies is reached', blocked: false }
  }
  const ent = await getEntitlements(db, accountId)
  if (ent && !ent.writable) return { ok: false, reason: 'the account is read-only', blocked: false }
  const cap = commentReplyCap(ent)
  if (Number.isFinite(cap)) {
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
    const used = (await countSince(db, accountId, monthStart, cap + 1)) + (await facebookRepliesSince(db, accountId, monthStart, cap + 1))
    if (used >= cap) return { ok: false, reason: "this month's public comment replies for the plan are used up", blocked: false }
  }

  const knowledge = await ai.retrieve(accountId, config, comment)
  const systemPrompt = `${buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'auto_reply', knowledge })}\n\n${PUBLIC_COMMENT_RULES}`
  const raw = await ai.generate({ config, systemPrompt, messages: [{ role: 'user', content: comment }] })
  void ai.logUsage({ accountId, provider: config.provider, model: config.model, usage: raw.usage, keySource: config.keySource })

  const text = raw.text.trim()
  if (raw.handoff || !text) return { ok: false, reason: 'the AI left it for a person', blocked: false }
  const safe = checkPublicReply(text)
  if (!safe.ok) return { ok: false, reason: safe.reason, blocked: true }
  return { ok: true, text: safe.text }
}
