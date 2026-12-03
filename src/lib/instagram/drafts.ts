import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Approve-first mode: the AI writes a reply but a person sends it.
// At most one draft is pending per conversation. A newer reply replaces it
// (the old one becomes 'superseded') and a hand-over cancels it, so a stale
// answer is never sitting there waiting to be sent.
// ============================================================

export type DraftStatus = 'pending' | 'sent' | 'dismissed' | 'superseded' | 'expired'

export interface DraftRow {
  id: string
  conversation_id: string
  content: string
  status: DraftStatus
  created_at: string
}

const MAX_DRAFT = 1000

/** Retire any pending draft for this chat (a newer reply or a hand-over replaces it). */
export async function supersedePendingDraft(db: SupabaseClient, accountId: string, conversationId: string): Promise<void> {
  const { error } = await db
    .from('instagram_ai_drafts')
    .update({ status: 'superseded', decided_at: new Date().toISOString() })
    .eq('account_id', accountId)
    .eq('conversation_id', conversationId)
    .eq('status', 'pending')
  if (error) console.error('[instagram ai] could not retire the old draft:', error.message)
}

/**
 * Save the AI's reply as the chat's one pending draft. Returns false when it
 * could not be stored (the reply is then not sent either: approve-first means
 * nothing goes out without a person).
 */
export async function createDraft(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; content: string },
): Promise<boolean> {
  const content = args.content.trim().slice(0, MAX_DRAFT)
  if (!content) return false
  await supersedePendingDraft(db, args.accountId, args.conversationId)
  const { error } = await db
    .from('instagram_ai_drafts')
    .insert({ account_id: args.accountId, conversation_id: args.conversationId, content, status: 'pending' })
  if (error) {
    console.error('[instagram ai] could not save a draft:', error.message)
    return false
  }
  return true
}

/** What a person may do with a draft. `text` is an edited version to send instead. */
export type DraftDecision = { action: 'send'; text: string | null } | { action: 'dismiss' }

export function parseDraftDecision(raw: unknown): DraftDecision | null {
  const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  if (b.action === 'dismiss') return { action: 'dismiss' }
  if (b.action === 'send') {
    if (b.text === undefined || b.text === null) return { action: 'send', text: null }
    if (typeof b.text !== 'string') return null
    const text = b.text.trim().slice(0, MAX_DRAFT)
    return text ? { action: 'send', text } : null
  }
  return null
}
