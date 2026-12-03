import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { createInstagram } from '@/lib/instagram'
import { getConnectionWithToken } from './connection'
import { supersedePendingDraft } from './drafts'
import { InstagramRouteError } from './route-errors'
import { getAccessToken } from './tokens'

/** Instagram allows a reply only within 24 hours of the customer's last message. */
export const REPLY_WINDOW_MS = 24 * 60 * 60 * 1000

export interface SendConversationMessageArgs {
  /** The caller's own (RLS) client: it can only see this business's rows. */
  supabase: SupabaseClient
  /** Service-role client, used only to read the encrypted Instagram token. */
  service: SupabaseClient
  accountId: string
  conversationId: string
  text: string
  /** 'ai' for an AI draft sent unchanged; 'inbox' for anything a person wrote or edited. */
  source: 'inbox' | 'ai'
  /** A person writing by hand takes the chat over from the AI; approving an AI draft does not. */
  pauseAi: boolean
  now?: () => Date
}

/**
 * Send one DM to a customer on behalf of a team member and record it. Throws an
 * InstagramRouteError (window_closed, not_connected, token_expired, send_failed,
 * not_found) the routes turn into a response.
 */
export async function sendConversationMessage(args: SendConversationMessageArgs): Promise<void> {
  const { supabase, service, accountId, conversationId, text } = args
  const now = args.now ?? (() => new Date())

  const { data: convo, error: convoErr } = await supabase
    .from('instagram_conversations')
    .select('id, ig_sender_id, last_inbound_at')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (convoErr) throw convoErr
  const c = convo as { id: string; ig_sender_id: string; last_inbound_at: string | null } | null
  if (!c) throw new InstagramRouteError('not_found', 404)
  if (!c.last_inbound_at || now().getTime() - new Date(c.last_inbound_at).getTime() > REPLY_WINDOW_MS) {
    throw new InstagramRouteError('window_closed', 409)
  }

  const conn = await getConnectionWithToken(service, accountId)
  if (!conn || conn.status === 'disconnected') throw new InstagramRouteError('not_connected', 409)
  if (conn.status === 'expired') throw new InstagramRouteError('token_expired', 409)

  const api = createInstagram()
  const token = await getAccessToken(service, api, conn, { encrypt, decrypt })
  const sent = await api.sendDm(token, { id: c.ig_sender_id }, text)
  if (!sent.ok) {
    if (sent.failure === 'token_invalid') {
      await service.from('instagram_connections').update({ status: 'expired' }).eq('id', conn.id)
      throw new InstagramRouteError('token_expired', 409)
    }
    if (sent.failure === 'window_closed') throw new InstagramRouteError('window_closed', 409)
    console.error('[instagram/send] provider error:', sent.error)
    throw new InstagramRouteError('send_failed', 502)
  }

  await supabase.from('instagram_messages').insert({
    account_id: accountId,
    conversation_id: c.id,
    direction: 'out',
    source: args.source,
    content: text,
    ig_message_id: sent.id ?? null,
  })
  await supabase
    .from('instagram_conversations')
    .update({
      last_message_at: now().toISOString(),
      last_message_preview: text.slice(0, 140),
      ...(args.pauseAi ? { ai_disabled: true } : {}),
    })
    .eq('id', c.id)
  // Writing by hand makes any waiting AI draft for this chat out of date.
  if (args.pauseAi) await supersedePendingDraft(service, accountId, c.id)
}
