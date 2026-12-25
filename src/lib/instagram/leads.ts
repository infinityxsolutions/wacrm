// ============================================================
// Turning an Instagram conversation into a CRM prospect.
//
// When a customer gives their phone number we:
//   1. reuse the CRM contact with that number, or create one,
//   2. tag it (optional),
//   3. open a deal in the chosen pipeline stage (optional),
//   4. record an `instagram_leads` row the team works through.
// All writes run as the service role from the webhook, scoped to the
// connection's own business. Every step after the lead row is best-effort:
// a tagging or deal hiccup must never lose the lead itself.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { findExistingContact } from '@/lib/contacts/dedupe'
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write'
import { enqueueCallback } from '@/lib/callbacks/queue'
import { leadNameFrom } from '@/lib/agent/lead-phone'
import { trackLeadCaptured } from '@/lib/nurture/track'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { notifyOwners } from '@/lib/owner-alerts/send'

export interface LeadRule {
  /** Null for a lead the AI collected (no automation rule behind it). */
  id: string | null
  trigger_source: 'dm' | 'comment' | 'story_reply' | 'story_mention' | 'ice_breaker'
  lead_pipeline_id: string | null
  lead_stage_id: string | null
  lead_tag_id: string | null
}

export interface LeadInput {
  accountId: string
  connectionId: string
  /** The person who connected Instagram: owner of rows we create. */
  ownerUserId: string | null
  conversationId: string
  username: string | null
  phone: string
  rule: LeadRule | null
  source: LeadRule['trigger_source']
}

export interface LeadResult {
  leadId: string
  contactId: string | null
  dealId: string | null
  createdContact: boolean
}

/** Owner for rows the system creates: the connecting admin, else the business owner. */
export async function resolveOwnerUserId(
  db: SupabaseClient,
  accountId: string,
  connectedBy: string | null,
): Promise<string | null> {
  if (connectedBy) return connectedBy
  const { data } = await db
    .from('profiles')
    .select('user_id')
    .eq('account_id', accountId)
    .eq('role', 'owner')
    .limit(1)
    .maybeSingle()
  return (data as { user_id?: string } | null)?.user_id ?? null
}

export async function captureLead(db: SupabaseClient, input: LeadInput): Promise<LeadResult> {
  const name = leadNameFrom(input.username)
  let contactId: string | null = null
  let createdContact = false
  let dealId: string | null = null

  // 1. CRM contact: reuse by phone, otherwise create (needs an owner for new rows).
  try {
    if (!input.ownerUserId) throw new Error('no owner user to attach the contact to')
    const existing = await findExistingContact(db, input.accountId, `+${input.phone}`)
    if (existing) {
      contactId = existing.id
    } else {
      const { data, error } = await db
        .from('contacts')
        .insert({
          account_id: input.accountId,
          user_id: input.ownerUserId,
          phone: `+${input.phone}`,
          name: name ?? (input.username ? `@${input.username}` : null),
          // Where this person came from, so the funnel report can group by channel.
          source: 'instagram',
        })
        .select('id')
        .single()
      if (error) throw error
      contactId = (data as { id: string }).id
      createdContact = true
    }
  } catch (err) {
    console.error('[instagram lead] contact sync failed:', err instanceof Error ? err.message : err)
  }

  // Only a brand-new contact should fire new_contact_created — a repeat
  // visitor sharing their number again in a later DM shouldn't re-fire
  // onboarding automations (same guard as the Facebook Lead Ads webhook).
  if (createdContact && contactId) {
    try {
      await runAutomationsForTrigger({
        accountId: input.accountId,
        triggerType: 'new_contact_created',
        contactId,
      })
    } catch (err) {
      console.error('[instagram lead] new_contact_created dispatch failed:', err instanceof Error ? err.message : err)
    }
    // An AI call-back, when the owner has them switched on for Instagram leads. Best-effort.
    try {
      await enqueueCallback(db, { accountId: input.accountId, contactId, source: 'instagram' })
    } catch (err) {
      console.error('[instagram lead] could not queue a call-back:', err instanceof Error ? err.message : err)
    }
  }

  // 2. Tag (best effort).
  if (contactId && input.rule?.lead_tag_id) {
    try {
      await addContactTagIfAbsent(db, { accountId: input.accountId, contactId, tagId: input.rule.lead_tag_id })
    } catch (err) {
      console.error('[instagram lead] tagging failed:', err instanceof Error ? err.message : err)
    }
  }

  // 3. Deal in the chosen pipeline stage (best effort).
  if (contactId && input.ownerUserId && input.rule?.lead_pipeline_id && input.rule.lead_stage_id) {
    try {
      const { data: acct } = await db.from('accounts').select('default_currency').eq('id', input.accountId).maybeSingle()
      const { data: deal, error } = await db
        .from('deals')
        .insert({
          account_id: input.accountId,
          user_id: input.ownerUserId,
          pipeline_id: input.rule.lead_pipeline_id,
          stage_id: input.rule.lead_stage_id,
          contact_id: contactId,
          title: `Instagram lead${input.username ? `: @${input.username}` : ''}`,
          value: 0,
          currency: (acct as { default_currency?: string } | null)?.default_currency ?? 'USD',
          status: 'open',
        })
        .select('id')
        .single()
      if (error) throw error
      dealId = (deal as { id: string }).id
    } catch (err) {
      console.error('[instagram lead] deal creation failed:', err instanceof Error ? err.message : err)
    }
  }

  // 4. The lead itself: one per conversation; a repeat updates the number.
  const row = {
    account_id: input.accountId,
    connection_id: input.connectionId,
    conversation_id: input.conversationId,
    phone: input.phone,
    name,
    source: input.source,
    automation_id: input.rule?.id ?? null,
    contact_id: contactId,
    deal_id: dealId,
  }
await trackLeadCaptured(db, { channel: 'instagram', conversationId: input.conversationId, contactId })
    const { data: existingLead } = await db
    .from('instagram_leads')
    .select('id')
    .eq('conversation_id', input.conversationId)
    .maybeSingle()
  if (existingLead) {
    const id = (existingLead as { id: string }).id
    await db.from('instagram_leads').update({ phone: input.phone, contact_id: contactId }).eq('id', id)
    return { leadId: id, contactId, dealId, createdContact }
  }
  const { data: lead, error } = await db.from('instagram_leads').insert(row).select('id').single()
  if (error || !lead) throw error ?? new Error('could not save the lead')
  // WhatsApp alert to the business's owners about the new Instagram lead. Never throws.
  if (contactId) await notifyOwners(db, input.accountId, { event: 'new_lead', contactId, source: 'instagram' })
  return { leadId: (lead as { id: string }).id, contactId, dealId, createdContact }
}
