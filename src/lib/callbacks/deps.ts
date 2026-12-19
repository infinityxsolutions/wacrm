import type { SupabaseClient } from '@supabase/supabase-js'
import { placeCall } from '@/lib/plivo/client'
import { loadDecryptedPlivoConfig } from '@/lib/plivo/config'
import { resolveConversationByPhone } from '@/lib/whatsapp/resolve-conversation'
import { sendMessageToConversation } from '@/lib/whatsapp/send-message'
import type { PostCallDeps } from './post-call'
import type { RunDeps } from './queue'

// ============================================================
// The real senders behind the queue: the approved WhatsApp template (the message
// that comes first) and the Plivo outbound call. Kept out of queue.ts so the queue
// stays testable offline.
// ============================================================

const digits = (phone: string) => phone.replace(/\D/g, '')

export function buildRunDeps(db: SupabaseClient): RunDeps {
  return {
    db,
    sendNotice: async (a) => {
      // resolveConversationByPhone requires a leading `+` (it rejects anything
      // without one, so a bare national number is never silently misrouted to
      // the wrong country) — this was stripping it along with the rest of the
      // formatting noise, so every notice failed with "must be an
      // international phone number with a leading +" and, by the "no message,
      // no call" rule, no call was ever placed either. placeCall below already
      // re-adds the `+`; this now does the same.
      const { conversationId } = await resolveConversationByPhone(db, a.accountId, `+${digits(a.phone)}`, a.name)
      await sendMessageToConversation(db, a.accountId, {
        conversationId,
        messageType: 'template',
        templateName: a.template,
        templateLanguage: a.language,
        templateParams: a.params,
      })
      // Start the follow-up clock, as the instant first message does: if they never reply, the
      // nurture engine nudges them later.
      const { data: nurture } = await db
        .from('nurture_contacts')
        .select('id')
        .eq('channel', 'whatsapp')
        .eq('conversation_id', conversationId)
        .maybeSingle()
      if (!nurture) {
        await db.from('nurture_contacts').insert({
          account_id: a.accountId,
          channel: 'whatsapp',
          conversation_id: conversationId,
          contact_id: a.contactId,
          stage: 'lead',
          last_inbound_at: new Date().toISOString(),
        })
      }
    },
    placeCall: async (a) => {
      const config = await loadDecryptedPlivoConfig(a.accountId)
      if (!config || !config.plivoPhoneNumber) throw new Error('Voice calling (Plivo) is not set up for this account')
      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL
      if (!siteUrl) throw new Error('NEXT_PUBLIC_SITE_URL is not set')
      const to = `+${digits(a.phone)}`
      // Same requirement as sendNotice above: resolveConversationByPhone needs the
      // leading `+`. `to` already has it — reuse it here instead of passing the
      // bare digits a second time.
      const { conversationId } = await resolveConversationByPhone(db, a.accountId, to, null)

      const { data: callRow, error } = await db
        .from('calls')
        .insert({
          account_id: a.accountId,
          contact_id: a.contactId,
          conversation_id: conversationId,
          phone_number_id: config.plivoPhoneNumber,
          provider: 'plivo',
          direction: 'outbound',
          status: 'ringing',
          pstn_number: to,
          callback_attempt_id: a.attemptId,
        })
        .select('id')
        .single()
      if (error || !callRow) throw new Error('Could not record the call')
      const callId = (callRow as { id: string }).id
      try {
        const { requestUuid } = await placeCall({
          authId: config.authId,
          authToken: config.authToken,
          from: config.plivoPhoneNumber,
          to,
          answerUrl: `${siteUrl}/api/plivo/webhook?call=${callId}`,
          hangupUrl: `${siteUrl}/api/plivo/webhook?call=${callId}&event=hangup`,
        })
        await db.from('calls').update({ plivo_call_uuid: requestUuid }).eq('id', callId)
      } catch (err) {
        await db.from('calls').update({ status: 'failed' }).eq('id', callId)
        throw err
      }
      return { callId }
    },
  }
}

export function buildPostCallDeps(db: SupabaseClient): PostCallDeps {
  return {
    db,
    sendText: async (a) => {
      await sendMessageToConversation(db, a.accountId, { conversationId: a.conversationId, messageType: 'text', contentText: a.text })
      return true
    },
  }
}
