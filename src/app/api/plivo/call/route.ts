import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { loadDecryptedPlivoConfig, supabaseAdmin } from '@/lib/plivo/config'
import { placeCall, PlivoApiError } from '@/lib/plivo/client'

/**
 * Place an outbound PSTN call to a contact — the "call" button on a
 * contact/conversation. Creates the `calls` row immediately (status
 * 'ringing'), same pattern as outbound WhatsApp calls (074): the local
 * record exists before Plivo confirms, and the webhook (hangup_url)
 * fills in status/duration as the call progresses.
 */
export async function POST(req: Request) {
  try {
    const { accountId, userId } = await requireRole('agent')
    const body = await req.json()
    const to = typeof body.to === 'string' ? body.to.trim() : ''
    const contactId = typeof body.contactId === 'string' ? body.contactId : null
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId : null
    // 'whatsapp' places this as a Business-Initiated WhatsApp voice call
    // (requires the recipient to have granted call permission — Meta/
    // Plivo enforce that, this route doesn't check it) instead of a
    // regular PSTN call. Everything else about the flow is identical;
    // only the `from` number, webhook route, and provider value differ.
    const channel = body.channel === 'whatsapp' ? 'whatsapp' : 'pstn'

    if (!to || !/^\+?[1-9]\d{6,14}$/.test(to)) {
      return NextResponse.json({ error: 'Enter a valid phone number in E.164 format' }, { status: 400 })
    }

    const config = await loadDecryptedPlivoConfig(accountId)
    const fromNumber = channel === 'whatsapp' ? config?.plivoWhatsappNumber : config?.plivoPhoneNumber
    if (!config || !fromNumber) {
      return NextResponse.json(
        {
          error:
            channel === 'whatsapp'
              ? 'WhatsApp calling is not configured for this account yet. Link your WhatsApp number in Settings → Voice calling.'
              : 'Plivo is not configured for this account yet. Set it up in Settings → Voice calling.',
        },
        { status: 400 },
      )
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!
    const webhookPath = channel === 'whatsapp' ? '/api/plivo/whatsapp-webhook' : '/api/plivo/webhook'
    const db = supabaseAdmin()

    const { data: callRow, error: insertErr } = await db
      .from('calls')
      .insert({
        account_id: accountId,
        contact_id: contactId,
        conversation_id: conversationId,
        phone_number_id: fromNumber,
        provider: channel === 'whatsapp' ? 'plivo_whatsapp' : 'plivo',
        direction: 'outbound',
        status: 'ringing',
        pstn_number: to,
        initiated_by: userId,
      })
      .select('id')
      .single()
    if (insertErr) throw insertErr

    try {
      const { requestUuid } = await placeCall({
        authId: config.authId,
        authToken: config.authToken,
        from: fromNumber,
        to,
        answerUrl: `${siteUrl}${webhookPath}?call=${callRow.id}`,
        hangupUrl: `${siteUrl}${webhookPath}?call=${callRow.id}&event=hangup`,
        ...(channel === 'whatsapp' ? { callType: 'whatsapp_voice' as const } : {}),
      })
      await db.from('calls').update({ plivo_call_uuid: requestUuid }).eq('id', callRow.id)
      return NextResponse.json({ callId: callRow.id, requestUuid })
    } catch (err) {
      // Local row stays as a record of the failed attempt; mark it so
      // it doesn't sit forever as "ringing" in the UI.
      await db.from('calls').update({ status: 'failed' }).eq('id', callRow.id)
      const message =
        err instanceof PlivoApiError ? `Plivo couldn't place the call: ${err.message}` : 'Failed to place the call'
      return NextResponse.json({ error: message }, { status: 502 })
    }
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    console.error('[plivo/call POST]', err)
    return NextResponse.json({ error: 'Failed to place call' }, { status: 500 })
  }
}
