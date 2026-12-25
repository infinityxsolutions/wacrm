// ============================================================
// Owner alerts for an inbound WhatsApp message.
//
// Called by the WhatsApp webhook once the message, contact and
// conversation are saved and the AI has had its turn:
//   * a contact's first message ever → "new lead" alert;
//   * a lead with no booking who writes again after QUIET_LEAD_HOURS of
//     silence → "needs a reply" alert.
// Never throws.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { hasActiveBooking } from '@/lib/appointments/store'
import { phonesMatch } from '@/lib/whatsapp/phone-utils'
import { isQuietLeadReturning } from './alerts'
import { notifyOwners } from './send'

export interface InboundAlertInput {
  accountId: string
  contactId: string
  conversationId: string
  /** Meta's id of the message that just arrived (stored as messages.message_id). */
  metaMessageId: string
  isFirstInboundMessage: boolean
  /** The ad's title when the person came from a click-to-WhatsApp ad. */
  adHeadline?: string | null
  fromAd: boolean
  text: string
  receivedAt: Date
  /** The sender's number; an owner writing to the business is not a lead. */
  fromPhone?: string | null
}

export async function alertOwnersForInbound(db: SupabaseClient, input: InboundAlertInput): Promise<void> {
  try {
    if (input.fromPhone) {
      const { data: owners } = await db.from('owner_alert_recipients').select('phone').eq('account_id', input.accountId)
      if (((owners ?? []) as { phone: string }[]).some((o) => phonesMatch(o.phone, input.fromPhone!))) return
    }
    if (input.isFirstInboundMessage) {
      await notifyOwners(db, input.accountId, {
        event: 'new_lead',
        contactId: input.contactId,
        conversationId: input.conversationId,
        source: input.fromAd ? 'whatsapp_ad' : 'whatsapp',
        askedAbout: input.adHeadline || input.text || null,
      })
      return
    }

    const { data } = await db
      .from('messages')
      .select('created_at, message_id')
      .eq('conversation_id', input.conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(5)
    const previous = ((data ?? []) as { created_at: string; message_id: string | null }[]).find(
      (m) => m.message_id !== input.metaMessageId && Date.parse(m.created_at) < input.receivedAt.getTime(),
    )
    if (!previous || !isQuietLeadReturning(previous.created_at, input.receivedAt)) return
    if (await hasActiveBooking(db, input.accountId, input.contactId, input.receivedAt)) return

    await notifyOwners(db, input.accountId, {
      event: 'needs_reply',
      contactId: input.contactId,
      conversationId: input.conversationId,
      reason: 'returned',
      lastMessage: input.text || null,
      occurrence: previous.created_at,
    })
  } catch (err) {
    console.error('[owner-alerts] inbound alert failed:', err instanceof Error ? err.message : err)
  }
}
