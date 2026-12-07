import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/facebook-leads/config'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendMessengerText, MessengerSendError } from '@/lib/facebook-messenger/send'

/** POST /api/facebook-messenger/conversations/:id/send — a human agent replying manually. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const { id } = await params
    const body = await request.json()
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text) return NextResponse.json({ error: 'Message text is required' }, { status: 400 })

    const db = supabaseAdmin()
    const { data: convo, error: convoErr } = await db
      .from('messenger_conversations')
      .select('id, psid, page_id')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle()
    if (convoErr) throw convoErr
    if (!convo) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })

    const { data: config } = await db
      .from('facebook_leads_config')
      .select('page_access_token_encrypted')
      .eq('account_id', accountId)
      .eq('page_id', convo.page_id)
      .maybeSingle()
    if (!config) {
      return NextResponse.json({ error: 'Facebook Page is not connected for this account' }, { status: 400 })
    }

    const { messageId } = await sendMessengerText({
      pageAccessToken: decrypt(config.page_access_token_encrypted as string),
      psid: convo.psid,
      text,
    })

    // A human reply means the bot should stand down on this thread,
    // same convention as the WhatsApp/Instagram auto-reply handoff.
    await db
      .from('messenger_conversations')
      .update({ ai_autoreply_disabled: true, last_message_at: new Date().toISOString() })
      .eq('id', id)

    const { data: message, error: insertErr } = await db
      .from('messenger_messages')
      .insert({
        conversation_id: id,
        account_id: accountId,
        direction: 'outbound',
        sender_type: 'agent',
        text,
        meta_message_id: messageId,
        sent_by: userId,
      })
      .select('id, direction, sender_type, text, created_at')
      .single()
    if (insertErr) throw insertErr

    return NextResponse.json({ message })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    if (err instanceof MessengerSendError) {
      return NextResponse.json({ error: `Messenger rejected the send: ${err.message}` }, { status: 502 })
    }
    console.error('[facebook-messenger/conversations/send]', err)
    return NextResponse.json({ error: 'Failed to send message' }, { status: 500 })
  }
}
