import type { SupabaseClient } from '@supabase/supabase-js'
import { getEntitlements, remaining, type Entitlements } from './entitlements'

// ============================================================
// Caps that sit on top of the plan allowances, so no single feature can use up
// the rest or run away:
//   * public comment replies: a quarter of the plan's monthly AI replies, counted separately,
//     so a burst of comments can never use up the direct-message replies
//   * one AI phone call: a fixed length, so one long call cannot burn the month's minutes
//   * inbound AI calls: refused once the month's voice minutes are used up
// Comped accounts are never capped. If the plan cannot be read, nothing is capped,
// as everywhere else in billing.
// ============================================================

/** Share of the plan's monthly AI replies that public comment replies may use. */
export const COMMENT_REPLY_SHARE = 0.25

/** An AI phone call is wrapped up politely after this long. */
export const MAX_AI_CALL_SECONDS = 8 * 60

/** Monthly cap on public comment replies for this plan; Infinity when uncapped. */
export function commentReplyCap(ent: Entitlements | null): number {
  if (!ent || ent.is_comped) return Number.POSITIVE_INFINITY
  return Math.floor(ent.limits.ai_replies_monthly * COMMENT_REPLY_SHARE)
}

/** May an AI phone call be answered or placed for this account right now? */
export async function voiceAllowed(db: SupabaseClient, accountId: string): Promise<boolean> {
  const ent = await getEntitlements(db, accountId)
  if (!ent) return true
  return ent.writable && remaining(ent, 'voice_minutes_monthly') >= 1
}

/** Has a call run past the per-call limit? */
export function callTooLong(startedAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!startedAt) return false
  const started = new Date(startedAt).getTime()
  return Number.isFinite(started) && now.getTime() - started > MAX_AI_CALL_SECONDS * 1000
}
