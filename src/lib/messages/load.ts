import type { SupabaseClient } from '@supabase/supabase-js'
import { COMMENT_MARK, sortChats, toChatItem, type ChatFacts, type ChatItem } from './unified'

const DAYS = 30
const PER_CHANNEL = 300

interface LastMessage {
  direction: string
  created_at: string
}

/**
 * Every chat of the last 30 days. Reads through the caller's own client, so
 * row-level security limits it to their business.
 */
export async function loadChats(db: SupabaseClient, accountId: string, now = Date.now()): Promise<ChatItem[]> {
  const since = new Date(now - DAYS * 24 * 60 * 60 * 1000).toISOString()
  const [wa, ig, ms, fb] = await Promise.all([
    db
      .from('conversations')
      .select(
        'id, last_message_text, last_message_at, last_inbound_at, last_reply_at, handled_at, ai_autoreply_disabled, ai_handoff_summary, contact:contacts(name, phone)',
      )
      .eq('account_id', accountId)
      .neq('status', 'closed')
      .gte('last_message_at', since)
      .order('last_message_at', { ascending: false })
      .limit(PER_CHANNEL),
    db
      .from('instagram_conversations')
      .select(
        'id, sender_username, last_message_preview, last_message_at, handled_at, ai_disabled, ai_handoff_summary, instagram_messages(direction, created_at)',
      )
      .eq('account_id', accountId)
      .gte('last_message_at', since)
      .order('last_message_at', { ascending: false })
      .limit(PER_CHANNEL)
      .order('created_at', { referencedTable: 'instagram_messages', ascending: false })
      .limit(1, { referencedTable: 'instagram_messages' }),
    db
      .from('messenger_conversations')
      .select('id, sender_name, last_message_at, handled_at, ai_autoreply_disabled, messenger_messages(direction, text, created_at)')
      .eq('account_id', accountId)
      .gte('last_message_at', since)
      .order('last_message_at', { ascending: false })
      .limit(PER_CHANNEL)
      .order('created_at', { referencedTable: 'messenger_messages', ascending: false })
      .limit(1, { referencedTable: 'messenger_messages' }),
    db
      .from('facebook_comments')
      .select('id, post_id, commenter_name, message, status, detail, handled_at, created_at')
      .eq('account_id', accountId)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(PER_CHANNEL),
  ])
  for (const r of [wa, ig, ms, fb]) if (r.error) throw r.error

  const facts: ChatFacts[] = []

  type WaRow = {
    id: string
    last_message_text: string | null
    last_message_at: string
    last_inbound_at: string | null
    last_reply_at: string | null
    handled_at: string | null
    ai_autoreply_disabled: boolean | null
    ai_handoff_summary: string | null
    contact: { name: string | null; phone: string | null } | null
  }
  for (const c of (wa.data ?? []) as unknown as WaRow[]) {
    const waiting = c.last_inbound_at && (!c.last_reply_at || c.last_reply_at < c.last_inbound_at)
    facts.push({
      channel: 'whatsapp',
      id: c.id,
      name: c.contact?.name || c.contact?.phone || null,
      preview: c.last_message_text,
      lastActivityAt: c.last_message_at,
      waitingSince: waiting ? c.last_inbound_at : null,
      handledAt: c.handled_at,
      aiOff: !!c.ai_autoreply_disabled,
      handoffNote: c.ai_autoreply_disabled ? c.ai_handoff_summary : null,
    })
  }

  type IgRow = {
    id: string
    sender_username: string | null
    last_message_preview: string | null
    last_message_at: string
    handled_at: string | null
    ai_disabled: boolean
    ai_handoff_summary: string | null
    instagram_messages: LastMessage[]
  }
  for (const c of (ig.data ?? []) as unknown as IgRow[]) {
    const last = c.instagram_messages[0]
    facts.push({
      channel: 'instagram',
      id: c.id,
      name: c.sender_username ? `@${c.sender_username}` : null,
      preview: c.last_message_preview,
      isComment: !!c.last_message_preview?.startsWith(COMMENT_MARK),
      lastActivityAt: c.last_message_at,
      waitingSince: last?.direction === 'in' ? last.created_at : null,
      handledAt: c.handled_at,
      aiOff: c.ai_disabled,
      handoffNote: c.ai_disabled ? c.ai_handoff_summary : null,
    })
  }

  type MsRow = {
    id: string
    sender_name: string | null
    last_message_at: string
    handled_at: string | null
    ai_autoreply_disabled: boolean
    messenger_messages: (LastMessage & { text: string | null })[]
  }
  for (const c of (ms.data ?? []) as unknown as MsRow[]) {
    const last = c.messenger_messages[0]
    facts.push({
      channel: 'messenger',
      id: c.id,
      name: c.sender_name,
      preview: last?.text ?? null,
      lastActivityAt: c.last_message_at,
      waitingSince: last?.direction === 'inbound' ? last.created_at : null,
      handledAt: c.handled_at,
      aiOff: c.ai_autoreply_disabled,
    })
  }

  type FbRow = {
    id: string
    post_id: string
    commenter_name: string
    message: string
    status: 'received' | 'replied' | 'held' | 'skipped' | 'failed'
    detail: string
    handled_at: string | null
    created_at: string
  }
  for (const c of (fb.data ?? []) as unknown as FbRow[]) {
    const held = c.status === 'held' || c.status === 'failed'
    facts.push({
      channel: 'facebook_comment',
      id: c.id,
      name: c.commenter_name || null,
      preview: c.message,
      isComment: true,
      lastActivityAt: c.created_at,
      waitingSince: held ? c.created_at : null,
      handledAt: c.handled_at,
      aiOff: false,
      handedOff: held,
      handoffNote: held ? c.detail || null : null,
      href: c.post_id ? `https://www.facebook.com/${c.post_id}` : undefined,
    })
  }

  return sortChats(facts.map((f) => toChatItem(f, now)))
}
