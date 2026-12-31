// ============================================================
// Instagram webhook processing: incoming DMs, story replies, story mentions
// and comments -> stored in the inbox -> answered by the first matching
// automation -> optionally turned into a CRM lead.
//
// Safety rules baked in:
//   * A business is found ONLY by the Instagram account id on the event.
//     There is no "try every stored token" fallback, so an event can never
//     be attributed to the wrong tenant.
//   * Every event is claimed in a dedupe table before anything is sent, so a
//     redelivery can never send a second DM (we prefer a missed reply to a
//     duplicate one).
//   * Replies are skipped for read-only (lapsed) accounts; messages are still stored.
//   * The "what is your number?" flow asks at most once per conversation, re-asks
//     once, and then stops. It can never loop.
//   * Never throws: Meta retries any non-200, and a retry storm helps nobody.
// ============================================================

import { isAiPaused, logAiActivity } from '@/lib/ai-controls/controls'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { AiConfig, ChatMessage, GenerateResult, AiUsage } from '@/lib/ai/types'
import { loadLeadQualification, loadQualificationFields, EMPTY_QUALIFICATION, type LeadQualification } from '@/lib/agent/qualification-store'
import type { QualField } from '@/lib/agent/qualification'
import { findFloorBreach, formatRupees, isMislabelledPrice, mislabelledNudge, renderPriceList } from '@/lib/pricing/negotiate'
import { loadPrices, type LoadedPrices } from '@/lib/pricing/store'
import { buildInstagramPrompt, handoffSummary, toChatMessages } from './ai-prompt'
import { bookSlot, markReadyToBook, moveDeal, saveAnswer, tagContact } from '@/lib/agent/crm-actions'
import { loadAgentMenu, type AgentMenu } from '@/lib/agent/menu'
import { bookingRefused, parseDecision, UNREADABLE_NUDGE } from '@/lib/agent/decision'
import { loadBookingContext, bookingTakenReply, type BookingContext } from '@/lib/appointments/context'
import { checkReplyPrices, describeUnlisted, extractAmounts } from './price-guard'
import { createDraft, supersedePendingDraft } from './drafts'
import type { InstagramApi } from './instagram.types'
import { parseLeadPhone } from '@/lib/agent/lead-phone'
import { captureLead, resolveOwnerUserId } from './leads'
import { findIceBreaker, pickAutomation, type AutomationRule, type RuleSource } from './matching'
import { getAccessToken } from './tokens'
import { describeShared, renderSharedPrompt, sharedLines, stripMarks, type AdReferral, type MediaAttachment } from './shared-context'
import { AI_PUBLIC_REPLY_PREFIX, draftPublicReply } from './public-reply'
import { recordRefusal, trackInbound } from '@/lib/nurture/track'
import { notifyOwners } from '@/lib/owner-alerts/send'

/** The business's AI agent, injected so the processor stays testable. */
export interface AiDeps {
  loadConfig: (accountId: string) => Promise<AiConfig | null>
  /** Rate limit and plan allowance check. */
  allowed: (accountId: string, config: AiConfig) => Promise<boolean>
  retrieve: (accountId: string, config: AiConfig, query: string) => Promise<string[]>
  generate: (args: { config: AiConfig; systemPrompt: string; messages: ChatMessage[] }) => Promise<GenerateResult>
  logUsage: (args: {
    accountId: string
    provider: AiConfig['provider']
    model: string
    usage: AiUsage | null
    keySource?: 'own' | 'platform'
  }) => Promise<void>
}

export interface AiSettings {
  enabled: boolean
  max_replies: number
  ask_phone: boolean
  goal: string
  guardrails: string
  lead_pipeline_id: string | null
  lead_stage_id: string | null
  lead_tag_id: string | null
  allow_tag_ids?: string[]
  allow_stage_ids?: string[]
  mode?: 'auto' | 'approve'
}

export interface ProcessorDeps {
  db: SupabaseClient
  api: InstagramApi
  /** Absent = AI replies are off everywhere. */
  ai?: AiDeps
  crypto: { encrypt: (s: string) => string; decrypt: (s: string) => string }
  /** Whether the business may change data (plan active). Unknown = true. */
  isWritable: (accountId: string) => Promise<boolean>
  now?: () => Date
  random?: () => number
}

export interface ProcessSummary {
  entries: number
  stored: number
  dmsSent: number
  commentsReplied: number
  leads: number
  aiReplies: number
  /** Replies the AI wrote for a person to approve (approve-first mode). */
  aiDrafts: number
  skipped: number
  failed: number
}

interface ConnectionRow {
  id: string
  account_id: string
  ig_user_id: string
  status: string
  access_token_enc: string
  token_expires_at: string | null
  connected_by: string | null
}

interface ConvoState {
  id: string
  hasUsername: boolean
  awaiting: 'phone' | 'follow' | null
  awaitingAutomationId: string | null
  awaitingAttempts: number
  awaitingSince: string | null
  aiDisabled: boolean
  /** True when this event opened the conversation (the person's first DM). */
  isNew?: boolean
}

export const DEFAULT_PUBLIC_REPLIES = ['Check your DMs! 📥', 'Sent! 🔥', 'Check inbox! ✨']
export const DEFAULT_CAPTURE_PROMPT = 'Could you share your WhatsApp number so we can send you the details?'
export const DEFAULT_CAPTURE_THANKS = 'Thank you! We will message you on WhatsApp shortly.'
export const DEFAULT_FOLLOW_PROMPT = 'Please follow us first 🙌 Then reply DONE and I will send it right away.'
export const FOLLOW_STILL_MISSING = "I can't see the follow yet. Please tap Follow on our profile, then reply DONE."
export const CAPTURE_RETRY = "Sorry, I couldn't read that number. Please send just your phone number, for example 9876543210."
const DM_COOLDOWN_MS = 60 * 1000
const COMMENT_COOLDOWN_MS = 24 * 60 * 60 * 1000
const AWAITING_TTL_MS = 24 * 60 * 60 * 1000
const MAX_NUDGES = 1

interface MessagingEvent {
  sender?: { id?: string }
  timestamp?: number
  referral?: AdReferral
  postback?: { mid?: string; payload?: string; title?: string; referral?: AdReferral }
  message?: {
    mid?: string
    text?: string
    is_echo?: boolean
    quick_reply?: { payload?: string }
    reply_to?: { story?: { id?: string } }
    attachments?: MediaAttachment[]
    referral?: AdReferral
  }
}

interface WebhookBody {
  entry?: {
    id?: string | number
    messaging?: MessagingEvent[]
    changes?: {
      field?: string
      value?: {
        id?: string
        text?: string
        parent_id?: string
        from?: { id?: string; username?: string }
        media?: { id?: string }
      }
    }[]
  }[]
}

type CommentValue = NonNullable<NonNullable<NonNullable<WebhookBody['entry']>[number]['changes']>[number]['value']>

export async function processInstagramWebhook(deps: ProcessorDeps, body: unknown): Promise<ProcessSummary> {
  const s: ProcessSummary = { entries: 0, stored: 0, dmsSent: 0, commentsReplied: 0, leads: 0, aiReplies: 0, aiDrafts: 0, skipped: 0, failed: 0 }
  const entries = (body as WebhookBody | null)?.entry
  if (!Array.isArray(entries)) return s

  for (const entry of entries) {
    s.entries++
    try {
      await processEntry(deps, entry, s)
    } catch (err) {
      s.failed++
      console.error('[instagram webhook] entry failed:', err instanceof Error ? err.message : err)
    }
  }
  return s
}

async function processEntry(deps: ProcessorDeps, entry: NonNullable<WebhookBody['entry']>[number], s: ProcessSummary) {
  const igId = entry.id === undefined ? '' : String(entry.id)
  if (!igId) return void s.skipped++

  const { data: connData, error: connErr } = await deps.db
    .from('instagram_connections')
    .select('id, account_id, ig_user_id, status, access_token_enc, token_expires_at, connected_by')
    .eq('ig_user_id', igId)
    .maybeSingle()
  if (connErr) throw connErr
  const conn = connData as ConnectionRow | null
  if (!conn || conn.status !== 'active') return void s.skipped++

  const { data: ruleData, error: ruleErr } = await deps.db
    .from('instagram_automations')
    .select(
      'id, trigger_source, trigger_type, trigger_value, media_id, reply_mode, dm_message, public_replies, is_active, capture_phone, capture_prompt, capture_thanks, lead_pipeline_id, lead_stage_id, lead_tag_id, require_follow, follow_prompt',
    )
    .eq('connection_id', conn.id)
    .eq('is_active', true)
  if (ruleErr) throw ruleErr
  const rules = (ruleData ?? []) as AutomationRule[]
  const writable = await deps.isWritable(conn.account_id).catch(() => true)
  const { data: aiData } = deps.ai
    ? await deps.db
        .from('instagram_ai_settings')
        .select('enabled, max_replies, ask_phone, goal, guardrails, lead_pipeline_id, lead_stage_id, lead_tag_id, allow_tag_ids, allow_stage_ids, mode')
        .eq('connection_id', conn.id)
        .maybeSingle()
    : { data: null }
  // The account-wide pause switch turns the AI off here exactly like the per-connection switch does.
  const aiPaused = (aiData as AiSettings | null)?.enabled ? await isAiPaused(deps.db, conn.account_id) : false
  const aiSettings = (aiData as AiSettings | null)?.enabled && !aiPaused ? (aiData as AiSettings) : null

  for (const event of entry.messaging ?? []) {
    try {
      await handleInbound(deps, conn, rules, writable, aiSettings, event, s)
    } catch (err) {
      s.failed++
      console.error('[instagram webhook] dm failed:', err instanceof Error ? err.message : err)
    }
  }
  for (const change of entry.changes ?? []) {
    if (change.field !== 'comments') continue
    try {
      await handleComment(deps, conn, rules, writable, aiSettings, change.value ?? {}, s)
    } catch (err) {
      s.failed++
      console.error('[instagram webhook] comment failed:', err instanceof Error ? err.message : err)
    }
  }
}

/** Claim an event id. False when it was already handled (a redelivery). */
async function claim(db: SupabaseClient, key: string): Promise<boolean> {
  const { error } = await db.from('instagram_event_log').insert({ event_key: key })
  if (!error) return true
  if (error.code === '23505') return false
  throw error
}

async function upsertConversation(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  senderId: string,
  username: string | null,
): Promise<ConvoState> {
  const { data, error } = await deps.db
    .from('instagram_conversations')
    .select('id, sender_username, awaiting, awaiting_automation_id, awaiting_attempts, awaiting_since, ai_disabled')
    .eq('connection_id', conn.id)
    .eq('ig_sender_id', senderId)
    .maybeSingle()
  if (error) throw error
  const existing = data as {
    id: string
    sender_username: string | null
    awaiting: 'phone' | 'follow' | null
    awaiting_automation_id: string | null
    awaiting_attempts: number
    awaiting_since: string | null
    ai_disabled: boolean
  } | null
  if (existing) {
    if (username && !existing.sender_username) {
      await deps.db.from('instagram_conversations').update({ sender_username: username }).eq('id', existing.id)
    }
    return {
      id: existing.id,
      hasUsername: !!(existing.sender_username || username),
      awaiting: existing.awaiting,
      awaitingAutomationId: existing.awaiting_automation_id,
      awaitingAttempts: existing.awaiting_attempts ?? 0,
      awaitingSince: existing.awaiting_since,
      aiDisabled: existing.ai_disabled === true,
    }
  }
  const fresh = (id: string, isNew = false): ConvoState => ({
    id, hasUsername: !!username, awaiting: null, awaitingAutomationId: null, awaitingAttempts: 0, awaitingSince: null, aiDisabled: false, isNew,
  })
  const { data: created, error: insErr } = await deps.db
    .from('instagram_conversations')
    .insert({ account_id: conn.account_id, connection_id: conn.id, ig_sender_id: senderId, sender_username: username })
    .select('id')
    .single()
  if (insErr || !created) {
    // Lost a race with a parallel event: read the winner.
    const { data: again } = await deps.db
      .from('instagram_conversations')
      .select('id')
      .eq('connection_id', conn.id)
      .eq('ig_sender_id', senderId)
      .maybeSingle()
    if (again) return fresh((again as { id: string }).id)
    throw insErr ?? new Error('could not create conversation')
  }
  return fresh((created as { id: string }).id, true)
}

async function storeMessage(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  conversationId: string,
  m: { direction: 'in' | 'out'; source: 'user' | 'automation' | 'ai'; content: string; igMessageId?: string | null; automationId?: string },
  now: Date,
): Promise<boolean> {
  const { error } = await deps.db.from('instagram_messages').insert({
    account_id: conn.account_id,
    conversation_id: conversationId,
    direction: m.direction,
    source: m.source,
    content: m.content.slice(0, 4000),
    ig_message_id: m.igMessageId ?? null,
    automation_id: m.automationId ?? null,
  })
  if (error) {
    if (error.code === '23505') return false
    throw error
  }
  const patch: Record<string, unknown> = {
    last_message_at: now.toISOString(),
    last_message_preview: m.content.slice(0, 140),
  }
  // Only a real DM (it has a message id) opens the 24-hour reply window.
  if (m.source === 'user' && m.direction === 'in' && m.igMessageId) patch.last_inbound_at = now.toISOString()
  await deps.db.from('instagram_conversations').update(patch).eq('id', conversationId)
// Any inbound customer message (DM or comment) resets the nurture clock.
      if (m.source === 'user' && m.direction === 'in') {
              await trackInbound(deps.db, { accountId: conn.account_id, channel: 'instagram', conversationId, now, text: m.content })
      }
      return true
}

/** True when this rule already answered this conversation within the cooldown. */
async function inCooldown(deps: ProcessorDeps, conversationId: string, ruleId: string, ms: number, now: Date) {
  const { data, error } = await deps.db
    .from('instagram_messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('automation_id', ruleId)
    .eq('direction', 'out')
    .gte('created_at', new Date(now.getTime() - ms).toISOString())
    .limit(1)
  if (error) throw error
  return ((data ?? []) as unknown[]).length > 0
}

async function markExpired(deps: ProcessorDeps, conn: ConnectionRow) {
  await deps.db.from('instagram_connections').update({ status: 'expired' }).eq('id', conn.id)
}

async function hasLead(deps: ProcessorDeps, conversationId: string): Promise<boolean> {
  const { data } = await deps.db.from('instagram_leads').select('id').eq('conversation_id', conversationId).maybeSingle()
  return !!data
}

async function setAwaiting(deps: ProcessorDeps, conversationId: string, ruleId: string, now: Date, kind: 'phone' | 'follow' = 'phone') {
  await deps.db
    .from('instagram_conversations')
    .update({ awaiting: kind, awaiting_automation_id: ruleId, awaiting_attempts: 0, awaiting_since: now.toISOString() })
    .eq('id', conversationId)
}

async function clearAwaiting(deps: ProcessorDeps, conversationId: string) {
  await deps.db
    .from('instagram_conversations')
    .update({ awaiting: null, awaiting_automation_id: null, awaiting_attempts: 0, awaiting_since: null })
    .eq('id', conversationId)
}

/**
 * The follow gate. A rule that requires a follow only sends its message to someone who follows the
 * business. When Instagram cannot say (an error, or the field is not available), the gate stays open
 * so a lead is never lost to a technical gap.
 */
async function isBlockedByFollowGate(deps: ProcessorDeps, rule: AutomationRule, token: string, userId: string): Promise<boolean> {
  if (!rule.require_follow) return false
  const follows = await deps.api.getFollowStatus(token, userId).catch(() => null)
  return follows === false
}

/** The reply text, with the phone question added when this rule collects leads and none is pending. */
function replyText(rule: AutomationRule, convo: ConvoState, leadExists: boolean): { text: string; asks: boolean } {
  const asks = rule.capture_phone && !leadExists && convo.awaiting !== 'phone'
  const text = asks
    ? `${rule.dm_message}\n\n${rule.capture_prompt.trim() || DEFAULT_CAPTURE_PROMPT}`.trim()
    : rule.dm_message
  return { text, asks }
}

async function handleInbound(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rules: AutomationRule[],
  writable: boolean,
  ai: AiSettings | null,
  event: MessagingEvent,
  s: ProcessSummary,
) {
  const msg = event.message
  const senderId = event.sender?.id
  if (!senderId || msg?.is_echo || senderId === conn.ig_user_id) return void s.skipped++

  // A tapped ice-breaker button arrives as a postback (or a quick reply) carrying our payload.
  const payload = event.postback?.payload ?? msg?.quick_reply?.payload ?? null
  const iceRule = findIceBreaker(rules, payload)
  const isIce = !!payload?.startsWith('ICE_BREAKER_')
  const mid = event.postback?.mid ?? msg?.mid ?? (isIce ? `${senderId}:${event.timestamp ?? 0}:${payload}` : null)
  if (!mid) return void s.skipped++

  const isMention = msg?.attachments?.some((a) => a.type === 'story_mention') === true
  const storyId = msg?.reply_to?.story?.id ?? null
  const text = isIce ? '' : stripMarks(msg?.text ?? '')
  // The ad they tapped or the reel they shared: "How much?" means nothing without it.
  const shared = describeShared(msg?.referral ?? event.postback?.referral ?? event.referral, msg?.attachments)
  if (!text && !isMention && !isIce && !shared) return void s.skipped++
  if (isIce && !iceRule) return void s.skipped++
  if (!(await claim(deps.db, `dm:${mid}`))) return void s.skipped++

  const source: RuleSource = isIce ? 'ice_breaker' : isMention ? 'story_mention' : storyId ? 'story_reply' : 'dm'
  const now = deps.now?.() ?? new Date()
  const token = await getAccessToken(deps.db, deps.api, conn, deps.crypto, now)
  const convo = await upsertConversation(deps, conn, senderId, null)
  let firstUsername: string | null = null
  if (!convo.hasUsername) {
    // First contact: learn the username for the inbox (best effort).
    const username = await deps.api.getUsername(token, senderId).catch(() => null)
    if (username) await deps.db.from('instagram_conversations').update({ sender_username: username }).eq('id', convo.id)
    firstUsername = username
  }
  if (convo.isNew) {
    // WhatsApp alert to the business's owners about a new Instagram chat. Never throws.
    await notifyOwners(deps.db, conn.account_id, {
      event: 'new_lead',
      contactId: '',
      source: 'instagram',
      askedAbout: text || (isMention ? 'a story mention' : shared || null),
      leadName: firstUsername ? `@${firstUsername}` : 'An Instagram user',
      refKey: `instagram:${convo.id}`,
    })
  }

  const label = isIce
    ? `🔘 Tapped: ${iceRule?.trigger_value ?? ''}`
    : isMention
      ? '📣 Mentioned you in a story'
      : storyId
        ? `📖 Story reply: ${text}`
        : text
  const content = [shared, label].filter(Boolean).join('\n')
  if (await storeMessage(deps, conn, convo.id, { direction: 'in', source: 'user', content, igMessageId: mid }, now)) {
    s.stored++
  }
  if (!writable) return
  // A reel on its own is only remembered: the question usually follows as its own message.
  if (!text && !isMention && !isIce) return

  // Are we waiting for this person's phone number?
  const waiting =
    convo.awaiting === 'phone' &&
    convo.awaitingSince !== null &&
    now.getTime() - new Date(convo.awaitingSince).getTime() < AWAITING_TTL_MS
  if (convo.awaiting === 'phone' && !waiting) await clearAwaiting(deps, convo.id)

  const rule = isIce ? iceRule : pickAutomation(rules, source, text, storyId)

  // Did a follow-gated rule ask this person to follow first? Any reply ("DONE") re-checks.
  const waitingFollow =
    convo.awaiting === 'follow' &&
    convo.awaitingSince !== null &&
    now.getTime() - new Date(convo.awaitingSince).getTime() < AWAITING_TTL_MS
  if (convo.awaiting === 'follow' && !waitingFollow) await clearAwaiting(deps, convo.id)
  if (waitingFollow && text) {
    const gated = rules.find((r) => r.id === convo.awaitingAutomationId && r.is_active) ?? null
    if (gated) {
      if (!(await isBlockedByFollowGate(deps, gated, token, senderId))) {
        await clearAwaiting(deps, convo.id)
        return void (await deliverRuleDm(deps, conn, gated, convo, { id: senderId }, token, now, s, false))
      }
      if (convo.awaitingAttempts < MAX_NUDGES) {
        await deps.db.from('instagram_conversations').update({ awaiting_attempts: convo.awaitingAttempts + 1 }).eq('id', convo.id)
        const sent = await deps.api.sendDm(token, { id: senderId }, FOLLOW_STILL_MISSING)
        if (sent.ok) {
          s.dmsSent++
          await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: FOLLOW_STILL_MISSING, igMessageId: sent.id ?? null, automationId: gated.id }, now)
        } else {
          s.failed++
          if (sent.failure === 'token_invalid') await markExpired(deps, conn)
        }
        return
      }
    }
    // Still not following after a nudge, or the rule is gone: stop waiting and handle the message normally.
    await clearAwaiting(deps, convo.id)
  }

  if (waiting && text) {
    const phone = parseLeadPhone(text)
    if (phone) {
      const waitingRule = rules.find((r) => r.id === convo.awaitingAutomationId) ?? null
      return void (await completeLead(deps, conn, convo, senderId, phone, token, now, s, {
        rule: waitingRule,
        dest: waitingRule,
        source: waitingRule?.trigger_source ?? 'dm',
        thanks: waitingRule?.capture_thanks.trim() || DEFAULT_CAPTURE_THANKS,
      }))
    }
    // Not a number. A real question gets an answer (by a rule or the AI); otherwise nudge, unless the AI is on.
    if (!rule && !ai) return void (await nudgeForPhone(deps, conn, convo, senderId, token, now, s))
  }

  // With the AI on, a bare phone number from someone who is not a lead yet becomes a lead.
  if (ai && !rule && !waiting && text && !(await hasLead(deps, convo.id))) {
    const phone = parseLeadPhone(text)
    if (phone) {
      return void (await completeLead(deps, conn, convo, senderId, phone, token, now, s, {
        rule: null,
        dest: { lead_pipeline_id: ai.lead_pipeline_id, lead_stage_id: ai.lead_stage_id, lead_tag_id: ai.lead_tag_id },
        source: 'dm',
        thanks: DEFAULT_CAPTURE_THANKS,
      }))
    }
  }

  if (!rule || !rule.dm_message.trim()) {
    if (!rule && ai && text && (source === 'dm' || source === 'story_reply')) {
      await agentReply(deps, conn, ai, convo, senderId, token, now, s)
    }
    return
  }

  const cooldown = source === 'story_mention' ? COMMENT_COOLDOWN_MS : DM_COOLDOWN_MS
  if (await inCooldown(deps, convo.id, rule.id, cooldown, now)) return void s.skipped++

  if (await isBlockedByFollowGate(deps, rule, token, senderId)) {
    return void (await sendFollowPrompt(deps, conn, rule, convo, { id: senderId }, token, now, s))
  }
  await deliverRuleDm(deps, conn, rule, convo, { id: senderId }, token, now, s, true)
}

/** Send a rule's message (with the phone question when the rule collects leads) and record it. */
async function deliverRuleDm(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rule: AutomationRule,
  convo: ConvoState,
  recipient: { id: string } | { commentId: string },
  token: string,
  now: Date,
  s: ProcessSummary,
  bump: boolean,
) {
  const { text: out, asks } = replyText(rule, convo, await hasLead(deps, convo.id))
  const sent = await deps.api.sendDm(token, recipient, out)
  if (!sent.ok) {
    s.failed++
    if (sent.failure === 'token_invalid') await markExpired(deps, conn)
    return
  }
  s.dmsSent++
  await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: out, igMessageId: sent.id ?? null, automationId: rule.id }, now)
  if (asks) await setAwaiting(deps, convo.id, rule.id, now)
  if (bump) await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}

/** A non-follower gets the rule's follow prompt instead of its message, and we wait for them to follow. */
async function sendFollowPrompt(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rule: AutomationRule,
  convo: ConvoState,
  recipient: { id: string } | { commentId: string },
  token: string,
  now: Date,
  s: ProcessSummary,
) {
  const text = rule.follow_prompt.trim() || DEFAULT_FOLLOW_PROMPT
  const sent = await deps.api.sendDm(token, recipient, text)
  if (!sent.ok) {
    s.failed++
    if (sent.failure === 'token_invalid') await markExpired(deps, conn)
    return
  }
  s.dmsSent++
  await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: text, igMessageId: sent.id ?? null, automationId: rule.id }, now)
  await setAwaiting(deps, convo.id, rule.id, now, 'follow')
  await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}

interface LeadOptions {
  rule: AutomationRule | null
  dest: { lead_pipeline_id: string | null; lead_stage_id: string | null; lead_tag_id: string | null } | null
  source: AutomationRule['trigger_source']
  /** Thank-you to send; null when the caller (the AI) already sent its own reply. */
  thanks: string | null
}

async function completeLead(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  convo: ConvoState,
  senderId: string,
  phone: string,
  token: string,
  now: Date,
  s: ProcessSummary,
  opts: LeadOptions,
) {
  const { data: convoRow } = await deps.db.from('instagram_conversations').select('sender_username').eq('id', convo.id).maybeSingle()
  const owner = await resolveOwnerUserId(deps.db, conn.account_id, conn.connected_by)
  await captureLead(deps.db, {
    accountId: conn.account_id,
    connectionId: conn.id,
    ownerUserId: owner,
    conversationId: convo.id,
    username: (convoRow as { sender_username?: string | null } | null)?.sender_username ?? null,
    phone,
    rule: opts.dest
      ? { id: opts.rule?.id ?? null, trigger_source: opts.source, ...opts.dest }
      : null,
    source: opts.source,
  })
  s.leads++
  await clearAwaiting(deps, convo.id)
  if (!opts.thanks) return

  const sent = await deps.api.sendDm(token, { id: senderId }, opts.thanks)
  if (sent.ok) {
    s.dmsSent++
    await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: opts.thanks, igMessageId: sent.id ?? null, automationId: opts.rule?.id }, now)
  } else if (sent.failure === 'token_invalid') {
    await markExpired(deps, conn)
  }
}

async function leadContactId(deps: ProcessorDeps, conversationId: string): Promise<string | null> {
  const { data } = await deps.db.from('instagram_leads').select('contact_id').eq('conversation_id', conversationId).maybeSingle()
  return (data as { contact_id: string | null } | null)?.contact_id ?? null
}

async function logAction(deps: ProcessorDeps, conn: ConnectionRow, conversationId: string, action: string, detail: string | null) {
  const { error } = await deps.db
    .from('instagram_ai_actions')
    .insert({ account_id: conn.account_id, conversation_id: conversationId, action, detail: detail?.slice(0, 500) ?? null })
  if (error) console.error('[instagram ai] could not log an action:', error.message)
}

/**
 * The AI answers a message no rule matched. It proposes a decision; every
 * action is validated (see lib/agent/decision.ts) and logged. It stops at the
 * owner's reply cap and whenever it asks for a person.
 */
async function agentReply(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  ai: AiSettings,
  convo: ConvoState,
  senderId: string,
  token: string,
  now: Date,
  s: ProcessSummary,
    /** Where to send the AI's own reply. A bare commenter has no open DM thread yet,
       *  so the first reply must go through Meta's private-reply-to-comment API
          *  (commentId); every later reply in the same conversation arrives as a normal
             *  DM event and uses the default (the sender's id). */
    replyTarget: { id: string } | { commentId: string } = { id: senderId },
) {
  const agent = deps.ai
  if (!agent || convo.aiDisabled) return void s.skipped++

  const config = await agent.loadConfig(conn.account_id)
  if (!config || !config.isActive) return void s.skipped++
  if (!(await agent.allowed(conn.account_id, config))) return void s.skipped++

  const { data: claimed, error: claimErr } = await deps.db.rpc('claim_instagram_ai_reply', {
    p_conversation: convo.id,
    p_max: ai.max_replies,
  })
  if (claimErr) {
    console.error('[instagram ai] claim_instagram_ai_reply failed:', claimErr)
    return void s.failed++
  }
  if (claimed !== true) return void s.skipped++

  const { data: rows } = await deps.db
    .from('instagram_messages')
    .select('direction, content, created_at')
    .eq('conversation_id', convo.id)
    .order('created_at', { ascending: false })
    .limit(20)
  const stored = ((rows ?? []) as { direction: 'in' | 'out'; content: string }[]).slice().reverse()
  const messages = toChatMessages(stored)
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? ''
  if (!lastUser) return void s.skipped++
  const shared = sharedLines(stored)

  // The tags and stages the owner has allowed the AI to use (empty = none).
  const menu: AgentMenu = await loadAgentMenu(deps.db, conn.account_id, ai.allow_tag_ids ?? [], ai.allow_stage_ids ?? []).catch(
    () => ({ tags: [], stages: [] }),
  )

  // Qualification questions the owner set up, and what is already known about this lead.
  // Answers are stored on the CRM contact, which exists once a phone number was captured.
  const qualFields = await loadQualificationFields(deps.db, conn.account_id).catch(() => [] as QualField[])
  let qualState: LeadQualification = EMPTY_QUALIFICATION
  if (qualFields.length > 0) {
    const contactId = await leadContactId(deps, convo.id)
    if (contactId) qualState = await loadLeadQualification(deps.db, conn.account_id, contactId).catch(() => EMPTY_QUALIFICATION)
  }

  // Appointment slots, when the owner switched booking on. Bookings are tied to a CRM
  // contact, which exists once a phone number was captured.
  const bookingContactId = await leadContactId(deps, convo.id)
  const booking: BookingContext | null = await loadBookingContext(deps.db, conn.account_id, bookingContactId, now).catch(() => null)

  let raw: GenerateResult
  let systemPrompt: string
  let knowledge: string[] = []
  // The owner's price list. Read with the service-role client; only the list prices
  // reach the model, the minimums stay in code (see lib/pricing).
  const prices = await loadPrices(deps.db, conn.account_id).catch(() => ({ bands: [], listing: [] }) as LoadedPrices)
  const priceList = renderPriceList(prices.listing)
  try {
    knowledge = await agent.retrieve(conn.account_id, config, [...shared.filter((l) => !lastUser.includes(l)), lastUser].join('\n')).catch(() => [] as string[])
    systemPrompt = buildInstagramPrompt({
      userPrompt: config.systemPrompt,
      knowledge,
      askPhone: ai.ask_phone,
      goal: ai.goal,
      guardrails: ai.guardrails,
      menu,
      priceList,
      shared: renderSharedPrompt(shared),
      qualification: qualFields.length > 0 ? { fields: qualFields, answers: qualState.answers, ready: qualState.ready } : undefined,
      booking: booking ? { context: booking, hasContact: bookingContactId !== null } : undefined,
    })
    raw = await agent.generate({ config, systemPrompt, messages })
  } catch (err) {
    s.failed++
    console.error('[instagram ai] generation failed:', err instanceof Error ? err.message : err)
    return
  }
  void agent.logUsage({ accountId: conn.account_id, provider: config.provider, model: config.model, usage: raw.usage, keySource: config.keySource })

  // generateReply strips the hand-over marker and flags it; keep the flag.
  const read = (g: GenerateResult) =>
    parseDecision(g.handoff ? '[[HANDOFF]]' : g.text, menu, qualFields, booking ? { slots: booking.slots, timeZone: booking.settings.timezone } : null)
  let decision = read(raw)
  if (decision.unreadable) {
    // A garbled answer is not a reason to leave the customer without a reply: ask
    // once more. If that fails too, the hand-over below still applies.
    try {
      const retry = await agent.generate({ config, systemPrompt: `${systemPrompt}\n\n${UNREADABLE_NUDGE}`, messages })
      void agent.logUsage({ accountId: conn.account_id, provider: config.provider, model: config.model, usage: retry.usage, keySource: config.keySource })
      decision = read(retry)
    } catch (err) {
      console.warn('[instagram ai] retry after an unreadable reply failed:', err instanceof Error ? err.message : err)
    }
  }
  // A refused time was never booked, so a reply that claims it must not go out.
  if (booking && !decision.handoff && bookingRefused(decision)) decision.reply = bookingTakenReply(booking)
  for (const note of decision.rejected) await logAction(deps, conn, convo.id, 'blocked', note)

  // Before any hand-over: a refusal counts even when a person takes the chat.
  for (const action of decision.actions) {
    if (action.type !== 'mark_refusal') continue
    await recordRefusal(deps.db, { accountId: conn.account_id, channel: 'instagram', conversationId: convo.id, level: action.level, now })
    await logAction(deps, conn, convo.id, 'mark_refusal', action.level === 'hard' ? 'Asked us to stop: no more follow-ups' : 'Said no politely: one follow-up in about a month')
  }

  if (decision.handoff) {
    const reason = decision.actions.find((a) => a.type === 'handoff')
    await deps.db
      .from('instagram_conversations')
      .update({ ai_disabled: true, ai_handoff_summary: handoffSummary(lastUser), ai_handoff_at: now.toISOString() })
      .eq('id', convo.id)
    await logAction(deps, conn, convo.id, 'handoff', reason && reason.type === 'handoff' ? reason.reason : null)
    await supersedePendingDraft(deps.db, conn.account_id, convo.id)
    return
  }

  for (const action of decision.actions) {
    if (action.type === 'capture_phone') {
      if (await hasLead(deps, convo.id)) continue
      await completeLead(deps, conn, convo, senderId, action.phone, token, now, s, {
        rule: null,
        dest: { lead_pipeline_id: ai.lead_pipeline_id, lead_stage_id: ai.lead_stage_id, lead_tag_id: ai.lead_tag_id },
        source: 'dm',
        thanks: null,
      })
      await logAction(deps, conn, convo.id, 'capture_phone', `+${action.phone}`)
    } else if (action.type === 'add_note') {
      const { data: lead } = await deps.db.from('instagram_leads').select('id, notes').eq('conversation_id', convo.id).maybeSingle()
      const l = lead as { id: string; notes: string | null } | null
      if (l) {
        const merged = [l.notes, action.text].filter(Boolean).join('\n').slice(0, 1000)
        await deps.db.from('instagram_leads').update({ notes: merged }).eq('id', l.id)
      }
      await logAction(deps, conn, convo.id, 'add_note', action.text)
    } else if (action.type === 'save_answer' || action.type === 'ready_to_book') {
      // Answers live on the CRM contact; one exists only after a phone number was captured
      // (possibly by an action earlier in this same decision, so look it up now).
      const contactId = await leadContactId(deps, convo.id)
      const r =
        action.type === 'save_answer'
          ? await saveAnswer(deps.db, { accountId: conn.account_id, contactId, fields: qualFields, field: action.field, value: action.value })
          : await markReadyToBook(deps.db, { accountId: conn.account_id, contactId, fields: qualFields })
      await logAction(deps, conn, convo.id, r.ok ? action.type : 'blocked', r.ok ? r.detail : `${action.type}: ${r.detail}`)
    } else if (action.type === 'book_appointment' && booking) {
      // A booking needs the CRM contact a captured phone number creates (possibly earlier in this same decision).
      const contactId = await leadContactId(deps, convo.id)
      const r = await bookSlot(deps.db, {
        accountId: conn.account_id,
        contactId,
        slot: action.slot,
        service: action.service,
        capacity: booking.settings.capacity,
        channel: 'instagram',
        timezone: booking.settings.timezone,
      })
      await logAction(deps, conn, convo.id, r.ok ? 'book_appointment' : 'blocked', r.ok ? r.detail : `book_appointment: ${r.detail}`)
      // The reply was written assuming the booking worked; if it did not, say so instead.
      if (!r.ok) decision.reply = bookingTakenReply(booking)
    } else if (action.type === 'tag_contact' || action.type === 'move_deal') {
      // Both need the CRM contact / deal that capturing a phone number creates.
      const { data: lead } = await deps.db.from('instagram_leads').select('contact_id, deal_id').eq('conversation_id', convo.id).maybeSingle()
      const l = lead as { contact_id: string | null; deal_id: string | null } | null
      if (action.type === 'tag_contact') {
        const r = await tagContact(deps.db, { accountId: conn.account_id, contactId: l?.contact_id ?? null, tag: action.tag })
        await logAction(deps, conn, convo.id, r.ok ? 'tag_contact' : 'blocked', r.ok ? r.detail : `tag_contact: ${r.detail}`)
      } else {
        const r = await moveDeal(deps.db, { accountId: conn.account_id, dealId: l?.deal_id ?? null, stage: action.stage })
        await logAction(deps, conn, convo.id, r.ok ? 'move_deal' : 'blocked', r.ok ? r.detail : `move_deal: ${r.detail}`)
      }
    }
  }

  // The reply may only state a price the owner wrote down (instructions, goal, rules,
  // knowledge base); a number the customer supplied does not count. In automatic mode a
  // reply that breaks this is not sent and the chat goes to a person; in approve-first
  // mode a person reads the draft anyway, so it is kept and the log carries the warning.
  const ownerSources = [config.systemPrompt, ai.goal, ai.guardrails, ...knowledge]
  const checkPrices = (reply: string | null) =>
    reply ? checkReplyPrices(reply, [...ownerSources, priceList]) : ({ ok: true } as const)
  // The minimum price is a hard floor: a reply that names a priced item and states an
  // amount below its minimum is never sent, whatever mode the AI is in.
  const checkFloor = (reply: string | null) =>
    reply && checkPrices(reply).ok ? findFloorBreach(reply, prices.bands, extractAmounts(reply).map((n) => n * 100)) : null
  let floorBreach = checkFloor(decision.reply)
  if (floorBreach && isMislabelledPrice(floorBreach, prices.bands)) {
    // A real listed price under the wrong name (the "Invisalign ad offer" price called "clear
    // aligners"). Ask once for a corrected wording; only its text is used, and it must pass
    // the same checks. Otherwise the hand-over below still applies.
    try {
      const retry = await agent.generate({ config, systemPrompt: `${systemPrompt}\n\n${mislabelledNudge(floorBreach, prices.bands)}`, messages })
      void agent.logUsage({ accountId: conn.account_id, provider: config.provider, model: config.model, usage: retry.usage, keySource: config.keySource })
      const fixed = read(retry)
      if (!fixed.unreadable && !fixed.handoff && fixed.actions.length === 0 && fixed.reply && checkPrices(fixed.reply).ok && !checkFloor(fixed.reply)) {
        decision.reply = fixed.reply
        floorBreach = null
      }
    } catch (err) {
      console.warn('[instagram ai] retry after a mislabelled price failed:', err instanceof Error ? err.message : err)
    }
  }
  const priceCheck = checkPrices(decision.reply)
  if (floorBreach) {
    await logAction(deps, conn, convo.id, 'blocked', `Reply held back: it quoted ${formatRupees(floorBreach.amountMinor)} for ${floorBreach.item}, below your minimum`)
    await deps.db
      .from('instagram_conversations')
      .update({ ai_disabled: true, ai_handoff_summary: handoffSummary(lastUser), ai_handoff_at: now.toISOString() })
      .eq('id', convo.id)
    await logAction(deps, conn, convo.id, 'handoff', 'The AI was about to go below your minimum price')
    await supersedePendingDraft(deps.db, conn.account_id, convo.id)
    return
  }
  if (!priceCheck.ok) {
    await logAction(deps, conn, convo.id, 'blocked', describeUnlisted(priceCheck.unlisted))
    if (ai.mode !== 'approve') {
      await deps.db
        .from('instagram_conversations')
        .update({ ai_disabled: true, ai_handoff_summary: handoffSummary(lastUser), ai_handoff_at: now.toISOString() })
        .eq('id', convo.id)
      await logAction(deps, conn, convo.id, 'handoff', 'The AI wanted to quote a price that is not in your knowledge base')
      await supersedePendingDraft(deps.db, conn.account_id, convo.id)
      return
    }
  }

  if (decision.reply && ai.mode === 'approve') {
    // Approve-first: keep the reply for a person to send, edit or dismiss.
    if (await createDraft(deps.db, { accountId: conn.account_id, conversationId: convo.id, content: decision.reply })) {
      s.aiDrafts++
      await logAction(deps, conn, convo.id, 'draft', decision.reply)
    } else s.failed++
  } else if (decision.reply) {
    const sent = await deps.api.sendDm(token, replyTarget, decision.reply)
    if (sent.ok) {
      s.dmsSent++
      s.aiReplies++
      await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'ai', content: decision.reply, igMessageId: sent.id ?? null }, now)
      await logAction(deps, conn, convo.id, 'reply', decision.reply)
    } else {
      s.failed++
      if (sent.failure === 'token_invalid') await markExpired(deps, conn)
    }
  }
}

async function nudgeForPhone(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  convo: ConvoState,
  senderId: string,
  token: string,
  now: Date,
  s: ProcessSummary,
) {
  // One nudge, then stop: out of attempts means quietly drop the question.
  if (convo.awaitingAttempts >= MAX_NUDGES) return void (await clearAwaiting(deps, convo.id))
  await deps.db.from('instagram_conversations').update({ awaiting_attempts: convo.awaitingAttempts + 1 }).eq('id', convo.id)
  const sent = await deps.api.sendDm(token, { id: senderId }, CAPTURE_RETRY)
  if (sent.ok) {
    s.dmsSent++
    await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: CAPTURE_RETRY, igMessageId: sent.id ?? null, automationId: convo.awaitingAutomationId ?? undefined }, now)
  } else if (sent.failure === 'token_invalid') {
    await markExpired(deps, conn)
  }
}

/** Posts the AI's public reply under a comment. Returns true when the token turned out to be invalid. */
async function publicAiReply(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  convo: ConvoState,
  v: CommentValue,
  token: string,
  now: Date,
  s: ProcessSummary,
  approveFirst: boolean,
): Promise<boolean> {
  // A public reply is visible to everyone and cannot be recalled, so approve-first mode
  // never posts one. The private answer still becomes a draft for a person to approve.
  if (!deps.ai || approveFirst || !v.id || !v.text) return false
  try {
    const draft = await draftPublicReply({ db: deps.db, ai: deps.ai, accountId: conn.account_id, comment: v.text, now })
    if (!draft.ok) {
      if (draft.blocked) await logAiActivity(deps.db, { accountId: conn.account_id, channel: 'instagram', kind: 'blocked', detail: `Public reply held back: ${draft.reason}` })
      return false
    }
    const res = await deps.api.replyToComment(token, v.id, draft.text)
    if (res.ok) {
      s.commentsReplied++
      await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'ai', content: `${AI_PUBLIC_REPLY_PREFIX}${draft.text}` }, now)
      await logAiActivity(deps.db, { accountId: conn.account_id, channel: 'instagram', kind: 'reply', detail: `Public reply: ${draft.text}` })
      return false
    }
    s.failed++
    if (res.failure === 'token_invalid') {
      await markExpired(deps, conn)
      return true
    }
  } catch (err) {
    console.error('[instagram] public AI reply failed:', err instanceof Error ? err.message : err)
  }
  return false
}

async function handleComment(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rules: AutomationRule[],
  writable: boolean,
  ai: AiSettings | null,
  v: CommentValue,
  s: ProcessSummary,
) {
  const commenterId = v.from?.id
  if (!v.id || !v.text || !commenterId || commenterId === conn.ig_user_id || v.parent_id) return void s.skipped++
  if (!writable) return void s.skipped++
  const rule = pickAutomation(rules, 'comment', v.text, v.media?.id ?? null)
if (!(await claim(deps.db, `cm:${v.id}`))) return void s.skipped++

  const now = deps.now?.() ?? new Date()
  const convo = await upsertConversation(deps, conn, commenterId, v.from?.username ?? null)
if (rule && (await inCooldown(deps, convo.id, rule.id, COMMENT_COOLDOWN_MS, now))) return void s.skipped++

  const token = await getAccessToken(deps.db, deps.api, conn, deps.crypto, now)
  if (await storeMessage(deps, conn, convo.id, { direction: 'in', source: 'user', content: `💬 Comment: ${v.text}` }, now)) {
    s.stored++
  }

  if (!rule) {
      if (!ai) return void s.skipped++
      // A short public line under the comment first (so the post shows the business answers), then the
      // private AI answer. A public reply that cannot be written or posted never stops the private one.
      const expired = await publicAiReply(deps, conn, convo, v, token, now, s, ai.mode === 'approve')
      if (expired) return
      await agentReply(deps, conn, ai, convo, commenterId, token, now, s, { commentId: v.id })
      return
  }

  if (rule.reply_mode !== 'dm_only') {
    const pool = rule.public_replies.filter((r) => r.trim())
    const list = pool.length > 0 ? pool : DEFAULT_PUBLIC_REPLIES
    const text = list[Math.floor((deps.random?.() ?? Math.random()) * list.length)] ?? DEFAULT_PUBLIC_REPLIES[0]!
    const res = await deps.api.replyToComment(token, v.id, text)
    if (res.ok) {
      s.commentsReplied++
      await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: `↩ Public reply: ${text}`, automationId: rule.id }, now)
    } else {
      s.failed++
      if (res.failure === 'token_invalid') return void (await markExpired(deps, conn))
    }
  }

  if (rule.reply_mode !== 'public_only' && rule.dm_message.trim()) {
    if (await isBlockedByFollowGate(deps, rule, token, commenterId)) {
      // The one private reply to this comment carries the follow prompt; the message follows once they reply.
      return void (await sendFollowPrompt(deps, conn, rule, convo, { commentId: v.id }, token, now, s))
    }
    // A private reply is allowed once per comment, so the phone question rides in the same message.
    await deliverRuleDm(deps, conn, rule, convo, { commentId: v.id }, token, now, s, false)
  }
  await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}
