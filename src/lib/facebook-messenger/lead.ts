import type { SupabaseClient } from '@supabase/supabase-js'
import { findPhoneInMessage } from '@/lib/agent/lead-phone'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { openLeadDeal } from '@/lib/pipeline/lead-deal'

// ============================================================
// A Messenger chat becomes a CRM lead the moment the person gives a phone
// number: find or create the contact, link the chat to it, and open a deal in
// the stage the owner chose for Facebook leads (none chosen = no deal).
// People who comment on the Page are invited into Messenger by the AI's public
// reply, so this is also where Facebook comment leads are captured.
// Best effort throughout: nothing here may stop the message being answered.
// ============================================================

export interface MessengerLeadResult {
  contactId: string
  createdContact: boolean
  dealId: string | null
}

export async function captureMessengerLead(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; text: string },
): Promise<MessengerLeadResult | null> {
  try {
    const { data: convo } = await db
      .from('messenger_conversations')
      .select('contact_id, sender_name')
      .eq('id', args.conversationId)
      .eq('account_id', args.accountId)
      .maybeSingle()
    const c = convo as { contact_id?: string | null; sender_name?: string | null } | null
    if (!c || c.contact_id) return null

    const digits = findPhoneInMessage(args.text)
    if (!digits) return null
    const phone = `+${digits}`

    let contactId: string | null = null
    let createdContact = false
    const existing = await findExistingContact(db, args.accountId, phone)
    if (existing) {
      contactId = existing.id
    } else {
      const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', args.accountId).maybeSingle()
      const ownerId = (account as { owner_user_id?: string | null } | null)?.owner_user_id
      if (!ownerId) return null
      const { data: created, error } = await db
        .from('contacts')
        .insert({
          account_id: args.accountId,
          user_id: ownerId,
          name: c.sender_name?.trim() || 'Messenger lead',
          phone,
          source: 'facebook_messenger',
        })
        .select('id')
        .single()
      if (created) {
        contactId = (created as { id: string }).id
        createdContact = true
      } else if (isUniqueViolation(error)) {
        contactId = (await findExistingContact(db, args.accountId, phone))?.id ?? null
      } else {
        console.error('[messenger lead] contact insert failed:', error?.message)
      }
    }
    if (!contactId) return null

    await db.from('messenger_conversations').update({ contact_id: contactId }).eq('id', args.conversationId)

    const { data: dest } = await db
      .from('facebook_leads_config')
      .select('lead_pipeline_id, lead_stage_id')
      .eq('account_id', args.accountId)
      .maybeSingle()
    const d = dest as { lead_pipeline_id?: string | null; lead_stage_id?: string | null } | null
    const deal = await openLeadDeal(db, {
      accountId: args.accountId,
      contactId,
      pipelineId: d?.lead_pipeline_id,
      stageId: d?.lead_stage_id,
      title: `Messenger lead: ${c.sender_name?.trim() || phone}`,
    })
    return { contactId, createdContact, dealId: deal?.dealId ?? null }
  } catch (err) {
    console.error('[messenger lead] capture failed:', err instanceof Error ? err.message : err)
    return null
  }
}

/** Prompt line for the Messenger AI while the chat is not yet a lead. */
export const MESSENGER_ASK_PHONE =
  'This person has not shared a phone number yet. When they want a consultation, a booking, a call back or a price for their own case, ask for their phone number so the team can call them. Ask once, politely; never insist.'
