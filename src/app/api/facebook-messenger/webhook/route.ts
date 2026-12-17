import { NextResponse } from 'next/server'
import { verifyMetaWebhookSignature, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { findMessengerAccountByPageId, supabaseAdmin } from '@/lib/facebook-leads/config'
import { sendMessengerText } from '@/lib/facebook-messenger/send'
import { maybeAutoReplyMessenger } from '@/lib/facebook-messenger/ai-reply'
import { isAiPaused } from '@/lib/ai-controls/controls'
import { handleFeedChange } from '@/lib/facebook-comments/handle'
import type { FeedValue } from '@/lib/facebook-comments/comment'

/**
 * Same app-wide verification handshake as the Lead Ads webhook (one
 * Page webhook subscription in the Meta App covers every Page) — see
 * that route's comment. Reuses the same verify token env var: both are
 * subscriptions on the same "Page" webhook object in the same Meta App.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const mode = searchParams.get('hub.mode')
  const challenge = searchParams.get('hub.challenge')
  const verifyToken = searchParams.get('hub.verify_token')
  const expected = process.env.FACEBOOK_LEADS_VERIFY_TOKEN

  if (mode !== 'subscribe' || !challenge || !verifyToken || !expected) {
    return NextResponse.json({ error: 'Missing verification parameters' }, { status: 400 })
  }
  if (!verifyTokenMatches(expected, verifyToken)) {
    return NextResponse.json({ error: 'Verify token mismatch' }, { status: 403 })
  }
  return new NextResponse(challenge, { status: 200 })
}

interface MessagingEvent {
  sender: { id: string }
  recipient: { id: string }
  timestamp: number
  message?: { mid: string; text?: string; is_echo?: boolean }
}
interface MessengerEntry {
  id: string // page id
  messaging?: MessagingEvent[]
  changes?: { field: string; value: FeedValue }[]
}

export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  const signature = request.headers.get('x-hub-signature-256')
  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: MessengerEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  for (const entry of body.entry ?? []) {
    // Page comments (`feed`). The same comment can also reach the Lead Ads webhook; its unique id
    // makes the second delivery a no-op.
    for (const change of entry.changes ?? []) {
      if (change.field !== 'feed') continue
      try {
        await handleFeedChange(entry.id, change.value)
      } catch (err) {
        console.error('[facebook-messenger/webhook] failed to process comment', err)
      }
    }
    for (const event of entry.messaging ?? []) {
      // Echoes are Meta reflecting back a message we (or another admin
      // in Page Inbox) sent — not a new inbound message. Skip them;
      // our own sends are already recorded at send time.
      if (!event.message || event.message.is_echo) continue
      try {
        await handleInboundMessage(entry.id, event)
      } catch (err) {
        console.error('[facebook-messenger/webhook] failed to process message', event.message?.mid, err)
      }
    }
  }

  return NextResponse.json({ status: 'ok' })
}

async function handleInboundMessage(pageId: string, event: MessagingEvent): Promise<void> {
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
