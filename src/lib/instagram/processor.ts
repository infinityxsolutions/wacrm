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

import type { SupabaseClient } from '@supabase/supabase-js'
import type { InstagramApi } from './instagram.types'
import { parseLeadPhone } from './lead-phone'
import { captureLead, resolveOwnerUserId } from './leads'
import { pickAutomation, type AutomationRule, type RuleSource } from './matching'
import { getAccessToken } from './tokens'

export interface ProcessorDeps {
  db: SupabaseClient
  api: InstagramApi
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
  awaiting: 'phone' | null
  awaitingAutomationId: string | null
  awaitingAttempts: number
  awaitingSince: string | null
}

export const DEFAULT_PUBLIC_REPLIES = ['Check your DMs! 📥', 'Sent! 🔥', 'Check inbox! ✨']
export const DEFAULT_CAPTURE_PROMPT = 'Could you share your WhatsApp number so we can send you the details?'
export const DEFAULT_CAPTURE_THANKS = 'Thank you! We will message you on WhatsApp shortly.'
export const CAPTURE_RETRY = "Sorry, I couldn't read that number. Please send just your phone number, for example 9876543210."
const DM_COOLDOWN_MS = 60 * 1000
const COMMENT_COOLDOWN_MS = 24 * 60 * 60 * 1000
const AWAITING_TTL_MS = 24 * 60 * 60 * 1000
const MAX_NUDGES = 1

interface MessagingEvent {
  sender?: { id?: string }
  timestamp?: number
  message?: {
    mid?: string
    text?: string
    is_echo?: boolean
    reply_to?: { story?: { id?: string } }
    attachments?: { type?: string }[]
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
  const s: ProcessSummary = { entries: 0, stored: 0, dmsSent: 0, commentsReplied: 0, leads: 0, skipped: 0, failed: 0 }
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
      'id, trigger_source, trigger_type, trigger_value, media_id, reply_mode, dm_message, public_replies, is_active, capture_phone, capture_prompt, capture_thanks, lead_pipeline_id, lead_stage_id, lead_tag_id',
    )
    .eq('connection_id', conn.id)
    .eq('is_active', true)
  if (ruleErr) throw ruleErr
  const rules = (ruleData ?? []) as AutomationRule[]
  const writable = await deps.isWritable(conn.account_id).catch(() => true)

  for (const event of entry.messaging ?? []) {
    try {
      await handleInbound(deps, conn, rules, writable, event, s)
    } catch (err) {
      s.failed++
      console.error('[instagram webhook] dm failed:', err instanceof Error ? err.message : err)
    }
  }
  for (const change of entry.changes ?? []) {
    if (change.field !== 'comments') continue
    try {
      await handleComment(deps, conn, rules, writable, change.value ?? {}, s)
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
    .select('id, sender_username, awaiting, awaiting_automation_id, awaiting_attempts, awaiting_since')
    .eq('connection_id', conn.id)
    .eq('ig_sender_id', senderId)
    .maybeSingle()
  if (error) throw error
  const existing = data as {
    id: string
    sender_username: string | null
    awaiting: 'phone' | null
    awaiting_automation_id: string | null
    awaiting_attempts: number
    awaiting_since: string | null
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
    }
  }
  const fresh = (id: string): ConvoState => ({
    id, hasUsername: !!username, awaiting: null, awaitingAutomationId: null, awaitingAttempts: 0, awaitingSince: null,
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
  return fresh((created as { id: string }).id)
}

async function storeMessage(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  conversationId: string,
  m: { direction: 'in' | 'out'; source: 'user' | 'automation'; content: string; igMessageId?: string | null; automationId?: string },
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

async function setAwaiting(deps: ProcessorDeps, conversationId: string, ruleId: string, now: Date) {
  await deps.db
    .from('instagram_conversations')
    .update({ awaiting: 'phone', awaiting_automation_id: ruleId, awaiting_attempts: 0, awaiting_since: now.toISOString() })
    .eq('id', conversationId)
}

async function clearAwaiting(deps: ProcessorDeps, conversationId: string) {
  await deps.db
    .from('instagram_conversations')
    .update({ awaiting: null, awaiting_automation_id: null, awaiting_attempts: 0, awaiting_since: null })
    .eq('id', conversationId)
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
  event: MessagingEvent,
  s: ProcessSummary,
) {
  const msg = event.message
  const senderId = event.sender?.id
  if (!msg?.mid || !senderId || msg.is_echo || senderId === conn.ig_user_id) return void s.skipped++

  const isMention = msg.attachments?.some((a) => a.type === 'story_mention') === true
  const storyId = msg.reply_to?.story?.id ?? null
  const text = msg.text?.trim() ?? ''
  if (!text && !isMention) return void s.skipped++
  if (!(await claim(deps.db, `dm:${msg.mid}`))) return void s.skipped++

  const source: RuleSource = isMention ? 'story_mention' : storyId ? 'story_reply' : 'dm'
  const now = deps.now?.() ?? new Date()
  const token = await getAccessToken(deps.db, deps.api, conn, deps.crypto, now)
  const convo = await upsertConversation(deps, conn, senderId, null)
  if (!convo.hasUsername) {
    // First contact: learn the username for the inbox (best effort).
    const username = await deps.api.getUsername(token, senderId).catch(() => null)
    if (username) await deps.db.from('instagram_conversations').update({ sender_username: username }).eq('id', convo.id)
  }

  const label = isMention ? '📣 Mentioned you in a story' : storyId ? `📖 Story reply: ${text}` : text
  if (await storeMessage(deps, conn, convo.id, { direction: 'in', source: 'user', content: label, igMessageId: msg.mid }, now)) {
    s.stored++
  }
  if (!writable) return

  // Are we waiting for this person's phone number?
  const waiting =
    convo.awaiting === 'phone' &&
    convo.awaitingSince !== null &&
    now.getTime() - new Date(convo.awaitingSince).getTime() < AWAITING_TTL_MS
  if (convo.awaiting === 'phone' && !waiting) await clearAwaiting(deps, convo.id)

  if (waiting && text) {
    const phone = parseLeadPhone(text)
    if (phone) return void (await completeLead(deps, conn, rules, convo, senderId, phone, token, now, s))
    // Not a number. If it is a real question that a rule answers, answer it; otherwise nudge.
    if (!pickAutomation(rules, source, text, storyId)) {
      return void (await nudgeForPhone(deps, conn, convo, senderId, token, now, s))
    }
  }

  const rule = pickAutomation(rules, source, text, storyId)
  if (!rule || !rule.dm_message.trim()) return
  const cooldown = source === 'story_mention' ? COMMENT_COOLDOWN_MS : DM_COOLDOWN_MS
  if (await inCooldown(deps, convo.id, rule.id, cooldown, now)) return void s.skipped++

  const { text: out, asks } = replyText(rule, convo, await hasLead(deps, convo.id))
  const sent = await deps.api.sendDm(token, { id: senderId }, out)
  if (!sent.ok) {
    s.failed++
    if (sent.failure === 'token_invalid') await markExpired(deps, conn)
    return
  }
  s.dmsSent++
  await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: out, igMessageId: sent.id ?? null, automationId: rule.id }, now)
  if (asks) await setAwaiting(deps, convo.id, rule.id, now)
  await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}

async function completeLead(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rules: AutomationRule[],
  convo: ConvoState,
  senderId: string,
  phone: string,
  token: string,
  now: Date,
  s: ProcessSummary,
) {
  const rule = rules.find((r) => r.id === convo.awaitingAutomationId) ?? null
  const { data: convoRow } = await deps.db.from('instagram_conversations').select('sender_username').eq('id', convo.id).maybeSingle()
  const owner = await resolveOwnerUserId(deps.db, conn.account_id, conn.connected_by)
  await captureLead(deps.db, {
    accountId: conn.account_id,
    connectionId: conn.id,
    ownerUserId: owner,
    conversationId: convo.id,
    username: (convoRow as { sender_username?: string | null } | null)?.sender_username ?? null,
    phone,
    rule,
    source: rule?.trigger_source ?? 'dm',
  })
  s.leads++
  await clearAwaiting(deps, convo.id)

  const thanks = rule?.capture_thanks.trim() || DEFAULT_CAPTURE_THANKS
  const sent = await deps.api.sendDm(token, { id: senderId }, thanks)
  if (sent.ok) {
    s.dmsSent++
    await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: thanks, igMessageId: sent.id ?? null, automationId: rule?.id }, now)
  } else if (sent.failure === 'token_invalid') {
    await markExpired(deps, conn)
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

async function handleComment(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rules: AutomationRule[],
  writable: boolean,
  v: CommentValue,
  s: ProcessSummary,
) {
  const commenterId = v.from?.id
  if (!v.id || !v.text || !commenterId || commenterId === conn.ig_user_id || v.parent_id) return void s.skipped++
  if (!writable) return void s.skipped++
  const rule = pickAutomation(rules, 'comment', v.text, v.media?.id ?? null)
  if (!rule) return void s.skipped++
  if (!(await claim(deps.db, `cm:${v.id}`))) return void s.skipped++

  const now = deps.now?.() ?? new Date()
  const convo = await upsertConversation(deps, conn, commenterId, v.from?.username ?? null)
  if (await inCooldown(deps, convo.id, rule.id, COMMENT_COOLDOWN_MS, now)) return void s.skipped++

  const token = await getAccessToken(deps.db, deps.api, conn, deps.crypto, now)
  if (await storeMessage(deps, conn, convo.id, { direction: 'in', source: 'user', content: `💬 Comment: ${v.text}` }, now)) {
    s.stored++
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
    // A private reply is allowed once per comment, so the phone question rides in the same message.
    const { text: out, asks } = replyText(rule, convo, await hasLead(deps, convo.id))
    const res = await deps.api.sendDm(token, { commentId: v.id }, out)
    if (res.ok) {
      s.dmsSent++
      await storeMessage(deps, conn, convo.id, { direction: 'out', source: 'automation', content: out, igMessageId: res.id ?? null, automationId: rule.id }, now)
      if (asks) await setAwaiting(deps, convo.id, rule.id, now)
    } else {
      s.failed++
      if (res.failure === 'token_invalid') await markExpired(deps, conn)
    }
  }
  await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}
