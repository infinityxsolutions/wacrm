import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Record that a person asked not to be called: mark the contact do-not-call and cancel any call-back
 * that has not been placed yet. Safe to call twice. A call already in progress is left to its own
 * opt-out handling. Returns how many pending call-backs were cancelled.
 */
export async function recordCallOptOut(db: SupabaseClient, args: { accountId: string; contactId: string; now?: Date }): Promise<number> {
  const now = (args.now ?? new Date()).toISOString()
  await db
    .from('contacts')
    .update({ call_opt_out: true, call_opt_out_at: now })
    .eq('id', args.contactId)
    .eq('account_id', args.accountId)
  const { data } = await db
    .from('callback_attempts')
    .update({ status: 'opted_out', detail: 'The person asked not to be called' })
    .eq('account_id', args.accountId)
    .eq('contact_id', args.contactId)
    .in('status', ['queued', 'notice_sent'])
    .select('id')
  return Array.isArray(data) ? data.length : 0
}
