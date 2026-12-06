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

    if (!to || !/^\+?[1-9]\d{6,14}$/.test(to)) {
      return NextResponse.json({ error: 'Enter a valid phone number in E.164 format' }, { status: 400 })
    }

    const config = await loadDecryptedPlivoConfig(accountId)
    if (!config || !config.plivoPhoneNumber) {
      return NextResponse.json(
        { error: 'Plivo is not configured for this account yet. Set it up in Settings → Voice calling.' },
        { status: 400 },
      )
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!
    const db = supabaseAdmin()

    const { data: callRow, error: insertErr } = await db
      .from('calls')
      .insert({
        account_id: accountId,
        contact_id: contactId,
        conversation_id: conversationId,
        phone_number_id: config.plivoPhoneNumber,
        provider: 'plivo',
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
        from: config.plivoPhoneNumber,
        to,
        answerUrl: `${siteUrl}/api/plivo/webhook?call=${callRow.id}`,
        hangupUrl: `${siteUrl}/api/plivo/webhook?call=${callRow.id}&event=hangup`,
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
