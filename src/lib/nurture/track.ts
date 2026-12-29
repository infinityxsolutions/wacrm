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
import { detectRefusal, isAcknowledgement, type Refusal } from './refusal'

export async function trackInbound(
  db: SupabaseClient,
  args: { accountId: string; channel: Channel; conversationId: string; now: Date; contactId?: string | null; text?: string | null },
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
    await trackRefusal(db, args)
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
  await trackRefusal(db, args)
  } catch (err) {
    console.error('[nurture track] inbound tracking failed:', err instanceof Error ? err.message : err)
  }
}

/** Record a refusal in this message, or forget an earlier soft one when they are talking to us again. */
async function trackRefusal(
  db: SupabaseClient,
  args: { accountId: string; channel: Channel; conversationId: string; now: Date; text?: string | null },
): Promise<void> {
  const text = args.text ?? ''
  const level = detectRefusal(text)
  if (level) return recordRefusal(db, { ...args, level })
  if (isAcknowledgement(text)) return
  const { error } = await db
    .from('nurture_contacts')
    .update({ refusal: null, refused_at: null })
    .eq('channel', args.channel)
    .eq('conversation_id', args.conversationId)
    .eq('refusal', 'soft')
  if (error) console.error('[nurture track] could not clear a refusal:', error.message)
}

/**
 * The person turned us down. Hard: no more follow-ups on any channel, for good.
 * Soft: the engine waits about a month and then follows up once. Never throws.
 */
export async function recordRefusal(
  db: SupabaseClient,
  args: { accountId: string; channel: Channel; conversationId: string; level: Refusal; now: Date },
): Promise<void> {
  try {
    const { data } = await db
      .from('nurture_contacts')
      .select('id, contact_id, opted_out')
      .eq('account_id', args.accountId)
      .eq('channel', args.channel)
      .eq('conversation_id', args.conversationId)
      .maybeSingle()
    const row = data as { id: string; contact_id: string | null; opted_out: boolean | null } | null
    if (!row || row.opted_out) return
    const at = args.now.toISOString()

    if (args.level === 'hard') {
      // On its own, so stopping never depends on the columns below.
      const stop = { opted_out: true, opted_out_at: at }
      const { error } = await db.from('nurture_contacts').update(stop).eq('id', row.id)
      if (error) console.error('[nurture track] could not stop follow-ups:', error.message)
      if (row.contact_id) {
        await db.from('nurture_contacts').update(stop).eq('account_id', args.accountId).eq('contact_id', row.contact_id).eq('opted_out', false)
      }
    }
    const { error } = await db.from('nurture_contacts').update({ refusal: args.level, refused_at: at }).eq('id', row.id)
    if (error) console.error('[nurture track] could not record a refusal:', error.message)
  } catch (err) {
    console.error('[nurture track] refusal tracking failed:', err instanceof Error ? err.message : err)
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
