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
 * (they cancelled a booking, say). Customer messages we hadn't answered by then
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
  // Walking back in time, `answeredAt` is when we next replied after each message.
  let answeredAt: Date | null = null
  const rows = newestFirst
    .filter((m, i) => {
      const at = new Date(m.created_at)
      if (m.sender_type !== 'customer') {
        answeredAt = at
        return true
      }
      if (i === 0 || !handledUntil || at >= handledUntil) return true
      return answeredAt !== null && answeredAt < handledUntil
    })
    .reverse()
  return rows
    .filter((m) => m.content_text && m.content_text.trim())
    .map((m) => ({
      role: m.sender_type === 'customer' ? 'user' : 'assistant',
      content: m.content_text!.trim(),
    }))
}
