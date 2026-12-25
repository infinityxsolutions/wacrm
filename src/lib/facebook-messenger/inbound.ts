import { findMessengerAccountByPageId, supabaseAdmin } from '@/lib/facebook-leads/config'
import { sendMessengerText } from '@/lib/facebook-messenger/send'
import { maybeAutoReplyMessenger } from '@/lib/facebook-messenger/ai-reply'
import { captureMessengerLead } from '@/lib/facebook-messenger/lead'
import { isAiPaused } from '@/lib/ai-controls/controls'
import { notifyOwners } from '@/lib/owner-alerts/send'

// ============================================================
// One inbound Messenger message for a connected Page. Shared by both Page
// webhook routes: Meta calls only ONE callback URL per app for the Page
// object (the Lead Ads route), so that route must handle messages too.
// ============================================================

export interface MessagingEvent {
  sender: { id: string }
  recipient: { id: string }
  timestamp: number
  message?: { mid: string; text?: string; is_echo?: boolean }
}

/** Process every non-echo message in one webhook entry; errors are logged, never thrown. */
export async function handleMessagingEvents(pageId: string, events: MessagingEvent[] | undefined, logTag: string): Promise<void> {
  for (const event of events ?? []) {
    // Echoes are Meta reflecting back a message we (or another admin in
    // Page Inbox) sent, not a new inbound message.
    if (!event.message || event.message.is_echo) continue
    try {
      await handleInboundMessage(pageId, event)
    } catch (err) {
      console.error(`[${logTag}] failed to process message`, event.message?.mid, err)
    }
  }
}

export async function handleInboundMessage(pageId: string, event: MessagingEvent): Promise<void> {
  const lookup = await findMessengerAccountByPageId(pageId)
  if (!lookup) return // Messenger not enabled (or not connected) for this Page

  const text = event.message?.text
  if (!text) return // v1 scope: text only (see migration 078)

  const db = supabaseAdmin()
  const psid = event.sender.id

  // Idempotency on Meta's own message id, same pattern as every other
  // webhook in this app.
  if (event.message?.mid) {
    const { data: already } = await db
      .from('messenger_messages')
      .select('id')
      .eq('meta_message_id', event.message.mid)
      .maybeSingle()
    if (already) return
  }

  const { data: existingConvo } = await db
    .from('messenger_conversations')
    .select('id')
    .eq('account_id', lookup.accountId)
    .eq('psid', psid)
    .maybeSingle()

  let conversationId = existingConvo?.id as string | undefined
  let isNewConversation = false
  if (!conversationId) {
    const { data: created, error } = await db
      .from('messenger_conversations')
      .insert({ account_id: lookup.accountId, page_id: pageId, psid, last_message_at: new Date().toISOString() })
      .select('id')
      .single()
    if (error || !created) {
      console.error('[facebook-messenger/webhook] failed to create conversation', error)
      return
    }
    conversationId = created.id
    isNewConversation = true
  } else {
    await db
      .from('messenger_conversations')
      .update({ last_message_at: new Date().toISOString() })
      .eq('id', conversationId)
  }
  if (!conversationId) return // unreachable in practice; narrows the type below

  await db.from('messenger_messages').insert({
    conversation_id: conversationId,
    account_id: lookup.accountId,
    direction: 'inbound',
    sender_type: 'customer',
    text,
    meta_message_id: event.message?.mid ?? null,
  })

  // A phone number in the chat turns it into a CRM contact and a deal (any time, AI or not).
  const captured = await captureMessengerLead(db, { accountId: lookup.accountId, conversationId, text })

  // WhatsApp alert to the business's owners: a new Messenger chat, and again once the person
  // shares a number (that alert carries the number). Never throws; dedupe keeps each to once.
  if (isNewConversation) {
    await notifyOwners(db, lookup.accountId, {
      event: 'new_lead',
      contactId: '',
      source: 'messenger',
      askedAbout: text,
      leadName: 'A Messenger user',
      refKey: `messenger:${conversationId}`,
    })
  }
  if (captured?.contactId) {
    await notifyOwners(db, lookup.accountId, { event: 'new_lead', contactId: captured.contactId, source: 'messenger', askedAbout: text })
  }

  if (!lookup.aiEnabled) return
  // The pause switch stops every autonomous reply, Messenger included.
  if (await isAiPaused(db, lookup.accountId)) return

  const reply = await maybeAutoReplyMessenger({
    db,
    accountId: lookup.accountId,
    conversationId,
    customerText: text,
  })
  if (!reply) return

  try {
    const { messageId } = await sendMessengerText({ pageAccessToken: lookup.pageAccessToken, psid, text: reply })
    await db.from('messenger_messages').insert({
      conversation_id: conversationId,
      account_id: lookup.accountId,
      direction: 'outbound',
      sender_type: 'bot',
      text: reply,
      meta_message_id: messageId,
    })
    await db
      .from('messenger_conversations')
      .update({ last_message_at: new Date().toISOString() })
      .eq('id', conversationId)
  } catch (err) {
    console.error('[facebook-messenger/webhook] AI reply send failed', err)
  }
}
