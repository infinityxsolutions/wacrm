import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'

interface DbMessage {
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
  created_at: string
}

/**
 * Fetch the last N text messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`. Non-text messages (media,
 * templates, interactive) are excluded — they carry no text to model.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 *
 * `handledUntil`: the team dealt with the customer's requests at this moment
 * (they cancelled a booking, say). Unanswered customer messages from before it
 * are left out, so the model doesn't take the old request for a new one. The
 * newest message always stays.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
  handledUntil: Date | null = null,
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select('sender_type, content_text, created_at')
    .eq('conversation_id', conversationId)
    .eq('content_type', 'text')
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const newestFirst = (data ?? []) as DbMessage[]
  const answered = newestFirst.findIndex((m) => m.sender_type !== 'customer')
  const unanswered = answered === -1 ? newestFirst.length : answered
  const rows = newestFirst
    .filter((m, i) => i === 0 || i >= unanswered || !handledUntil || new Date(m.created_at) >= handledUntil)
    .reverse()
  return rows
    .filter((m) => m.content_text && m.content_text.trim())
    .map((m) => ({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content: m.content_text!.trim(),
    }))
}
