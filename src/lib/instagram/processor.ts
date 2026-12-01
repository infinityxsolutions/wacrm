// ============================================================
// Instagram webhook processing: incoming DMs and comments -> stored in the
// inbox -> answered by the first matching automation.
//
// Safety rules baked in:
//   * A business is found ONLY by the Instagram account id on the event.
//     There is no "try every stored token" fallback, so an event can never
//     be attributed to the wrong tenant.
//   * Every event is claimed in a dedupe table before anything is sent, so a
//     redelivery can never send a second DM (we prefer a missed reply to a
//     duplicate one).
//   * Replies are skipped for read-only (lapsed) accounts; messages are still stored.
//   * Never throws: Meta retries any non-200, and a retry storm helps nobody.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import type { InstagramApi } from './instagram.types'
import { pickAutomation, type AutomationRule } from './matching'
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
}

export const DEFAULT_PUBLIC_REPLIES = ['Check your DMs! 📥', 'Sent! 🔥', 'Check inbox! ✨']
const DM_COOLDOWN_MS = 60 * 1000
const COMMENT_COOLDOWN_MS = 24 * 60 * 60 * 1000

interface WebhookBody {
  entry?: {
    id?: string | number
    messaging?: {
      sender?: { id?: string }
      timestamp?: number
      message?: { mid?: string; text?: string; is_echo?: boolean }
    }[]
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

export async function processInstagramWebhook(deps: ProcessorDeps, body: unknown): Promise<ProcessSummary> {
  const s: ProcessSummary = { entries: 0, stored: 0, dmsSent: 0, commentsReplied: 0, skipped: 0, failed: 0 }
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
    .select('id, account_id, ig_user_id, status, access_token_enc, token_expires_at')
    .eq('ig_user_id', igId)
    .maybeSingle()
  if (connErr) throw connErr
  const conn = connData as ConnectionRow | null
  if (!conn || conn.status !== 'active') return void s.skipped++

  const { data: ruleData, error: ruleErr } = await deps.db
    .from('instagram_automations')
    .select('id, trigger_source, trigger_type, trigger_value, media_id, reply_mode, dm_message, public_replies, is_active')
    .eq('connection_id', conn.id)
    .eq('is_active', true)
  if (ruleErr) throw ruleErr
  const rules = (ruleData ?? []) as AutomationRule[]
  const writable = await deps.isWritable(conn.account_id).catch(() => true)

  for (const event of entry.messaging ?? []) {
    try {
      await handleDm(deps, conn, rules, writable, event, s)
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
): Promise<{ id: string; hasUsername: boolean }> {
  const { data, error } = await deps.db
    .from('instagram_conversations')
    .select('id, sender_username')
    .eq('connection_id', conn.id)
    .eq('ig_sender_id', senderId)
    .maybeSingle()
  if (error) throw error
  const existing = data as { id: string; sender_username: string | null } | null
  if (existing) {
    if (username && !existing.sender_username) {
      await deps.db.from('instagram_conversations').update({ sender_username: username }).eq('id', existing.id)
    }
    return { id: existing.id, hasUsername: !!(existing.sender_username || username) }
  }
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
    if (again) return { id: (again as { id: string }).id, hasUsername: !!username }
    throw insErr ?? new Error('could not create conversation')
  }
  return { id: (created as { id: string }).id, hasUsername: !!username }
}

async function storeMessage(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  conversationId: string,
  m: { direction: 'in' | 'out'; source: 'user' | 'automation'; content: string; igMessageId?: string | null; automationId?: string },
  inbound: boolean,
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
  if (inbound && m.source === 'user' && m.direction === 'in' && m.igMessageId) patch.last_inbound_at = now.toISOString()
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

async function handleDm(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rules: AutomationRule[],
  writable: boolean,
  event: NonNullable<NonNullable<WebhookBody['entry']>[number]['messaging']>[number],
  s: ProcessSummary,
) {
  const msg = event.message
  const senderId = event.sender?.id
  if (!msg?.text || !msg.mid || !senderId || msg.is_echo || senderId === conn.ig_user_id) return void s.skipped++
  if (!(await claim(deps.db, `dm:${msg.mid}`))) return void s.skipped++

  const now = deps.now?.() ?? new Date()
  const token = await getAccessToken(deps.db, deps.api, conn, deps.crypto, now)
  const convo = await upsertConversation(deps, conn, senderId, null)
  const conversationId = convo.id
  if (!convo.hasUsername) {
    // First contact: learn the username for the inbox (best effort).
    const username = await deps.api.getUsername(token, senderId).catch(() => null)
    if (username) await deps.db.from('instagram_conversations').update({ sender_username: username }).eq('id', conversationId)
  }

  if (await storeMessage(deps, conn, conversationId, { direction: 'in', source: 'user', content: msg.text, igMessageId: msg.mid }, true, now)) {
    s.stored++
  }

  const rule = writable ? pickAutomation(rules, 'dm', msg.text) : null
  if (!rule || !rule.dm_message.trim()) return
  if (await inCooldown(deps, conversationId, rule.id, DM_COOLDOWN_MS, now)) return void s.skipped++

  const sent = await deps.api.sendDm(token, { id: senderId }, rule.dm_message)
  if (!sent.ok) {
    s.failed++
    if (sent.failure === 'token_invalid') await markExpired(deps, conn)
    return
  }
  s.dmsSent++
  await storeMessage(deps, conn, conversationId, { direction: 'out', source: 'automation', content: rule.dm_message, igMessageId: sent.id ?? null, automationId: rule.id }, false, now)
  await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}

async function handleComment(
  deps: ProcessorDeps,
  conn: ConnectionRow,
  rules: AutomationRule[],
  writable: boolean,
  v: NonNullable<NonNullable<WebhookBody['entry']>[number]['changes']>[number]['value'] & object,
  s: ProcessSummary,
) {
  const commenterId = v.from?.id
  if (!v.id || !v.text || !commenterId || commenterId === conn.ig_user_id || v.parent_id) return void s.skipped++
  if (!writable) return void s.skipped++
  const rule = pickAutomation(rules, 'comment', v.text, v.media?.id ?? null)
  if (!rule) return void s.skipped++
  if (!(await claim(deps.db, `cm:${v.id}`))) return void s.skipped++

  const now = deps.now?.() ?? new Date()
  const conversationId = (await upsertConversation(deps, conn, commenterId, v.from?.username ?? null)).id
  if (await inCooldown(deps, conversationId, rule.id, COMMENT_COOLDOWN_MS, now)) return void s.skipped++

  const token = await getAccessToken(deps.db, deps.api, conn, deps.crypto, now)
  if (await storeMessage(deps, conn, conversationId, { direction: 'in', source: 'user', content: `💬 Comment: ${v.text}` }, true, now)) {
    s.stored++
  }

  if (rule.reply_mode !== 'dm_only') {
    const pool = rule.public_replies.filter((r) => r.trim())
    const list = pool.length > 0 ? pool : DEFAULT_PUBLIC_REPLIES
    const text = list[Math.floor((deps.random?.() ?? Math.random()) * list.length)] ?? DEFAULT_PUBLIC_REPLIES[0]!
    const res = await deps.api.replyToComment(token, v.id, text)
    if (res.ok) {
      s.commentsReplied++
      await storeMessage(deps, conn, conversationId, { direction: 'out', source: 'automation', content: `↩ Public reply: ${text}`, automationId: rule.id }, false, now)
    } else {
      s.failed++
      if (res.failure === 'token_invalid') return void (await markExpired(deps, conn))
    }
  }

  if (rule.reply_mode !== 'public_only' && rule.dm_message.trim()) {
    const res = await deps.api.sendDm(token, { commentId: v.id }, rule.dm_message)
    if (res.ok) {
      s.dmsSent++
      await storeMessage(deps, conn, conversationId, { direction: 'out', source: 'automation', content: rule.dm_message, igMessageId: res.id ?? null, automationId: rule.id }, false, now)
    } else {
      s.failed++
      if (res.failure === 'token_invalid') await markExpired(deps, conn)
    }
  }
  await deps.db.rpc('bump_instagram_automation', { p_id: rule.id })
}
