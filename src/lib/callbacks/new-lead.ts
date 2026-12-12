import type { SupabaseClient } from '@supabase/supabase-js'
import { buildFirstTouchDeps } from '@/lib/first-touch/deps'
import { sendFirstTouch } from '@/lib/first-touch/first-touch'
import { enqueueCallback } from './queue'

/**
 * What happens to a brand-new lead: a call-back when the owner has them switched on for this source
 * (its message carries the reason and the benefit, so it takes the place of the plain welcome),
 * otherwise the instant welcome message. Best-effort: a failure here never loses the lead.
 */
export async function onNewLead(
  db: SupabaseClient,
  args: { accountId: string; contactId: string; source: string; service?: string | null },
): Promise<void> {
  let queued = false
  try {
    queued = (await enqueueCallback(db, { accountId: args.accountId, contactId: args.contactId, source: args.source, service: args.service ?? '' })) === 'queued'
  } catch (err) {
    console.error('[callbacks] could not queue a call-back:', err instanceof Error ? err.message : err)
  }
  if (queued) return
  await sendFirstTouch(buildFirstTouchDeps(db), { accountId: args.accountId, contactId: args.contactId, source: args.source, service: args.service ?? null })
}
