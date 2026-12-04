// ============================================================
// Keeps `nurture_contacts` (071_nurture.sql) in step with real traffic.
// Called from both channels' webhook processors on every inbound message
// (a fresh customer message always resets the silence clock and clears the
// "engaged since last nudge" flag back to false-until-next-nudge) and from
// lead capture (phone given -> promote cold -> lead). Best-effort: a
// tracking hiccup must never block a reply from going out.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Channel, NurtureStage } from './engine'

export async function trackInbound(
  db: SupabaseClient,
  args: { accountId: string; channel: Channel; conversationId: string; now: Date; contactId?: string | null },
  ): Promise<void> {
  try {
    const { data: existing } = await db
    .from('nurture_contacts')
    .select('id')
    .eq('channel', args.channel)
    .eq('conversation_id', args.conversationId)
    .maybeSingle()

  if (existing) {
    await db
    .from('nurture_contacts')
    .update({ last_inbound_at: args.now.toISOString(), engaged_since_last_nudge: true })
    .eq('id', (existing as { id: string }).id)
    return
  }

  await db.from('nurture_contacts').insert({
    account_id: args.accountId,
    channel: args.channel,
    conversation_id: args.conversationId,
    contact_id: args.contactId ?? null,
    stage: args.channel === 'whatsapp' ? 'lead' : 'cold',
    last_inbound_at: args.now.toISOString(),
  })
  } catch (err) {
    console.error('[nurture track] inbound tracking failed:', err instanceof Error ? err.message : err)
  }
}

export async function trackLeadCaptured(
  db: SupabaseClient,
  args: { channel: Channel; conversationId: string; contactId: string | null },
  ): Promise<void> {
  try {
    const { data: existing } = await db
    .from('nurture_contacts')
    .select('id, stage')
    .eq('channel', args.channel)
    .eq('conversation_id', args.conversationId)
    .maybeSingle()

  const patch: { stage: NurtureStage; contact_id: string | null } = { stage: 'lead', contact_id: args.contactId }

  if (existing) {
    await db.from('nurture_contacts').update(patch).eq('id', (existing as { id: string }).id)
    return
  }
    console.warn('[nurture track] lead captured before any inbound was tracked:', args.channel, args.conversationId)
  } catch (err) {
    console.error('[nurture track] lead-capture tracking failed:', err instanceof Error ? err.message : err)
  }
}
