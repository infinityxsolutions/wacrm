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
 *
 * This is a BRIDGED call, not the AI voice agent: Plivo rings the
 * agent's own phone first (profiles.bridge_phone_number — see
 * 107_agent_bridge_phone.sql), and only once the agent actually
 * answers does src/app/api/plivo/bridge/[id]/route.ts dial the
 * contact and bridge the two legs together. An agent pressing Call
 * wants to talk to the customer themselves, not have the AI answer
 * for them, and this also gets them real hold/mute/transfer for free
 * from their own phone's call screen — see that route's doc comment
 * for why that is the only way to get those without a WebRTC/SIP
 * softphone. Automated AI calling (the callback queue, automations)
 * calls placeCall() directly and is unaffected by this route.
 */
export async function POST(req: Request) {
  try {
    const { accountId, userId, supabase } = await requireRole('agent')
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

    const { data: callerProfile } = await supabase
      .from('profiles')
      .select('bridge_phone_number')
      .eq('user_id', userId)
      .maybeSingle()
    const bridgePhone = (callerProfile?.bridge_phone_number as string | null)?.trim() || null
    if (!bridgePhone) {
      return NextResponse.json(
        { error: 'Add your phone number in Settings → Profile to make calls — Plivo rings you first, then connects you to the contact.' },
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
      // Ring the agent, not the contact — answerUrl is the bridge
      // route, which dials `to` only once this leg (the agent's phone)
      // is answered.
      const { requestUuid } = await placeCall({
        authId: config.authId,
        authToken: config.authToken,
        from: config.plivoPhoneNumber,
        to: bridgePhone,
        answerUrl: `${siteUrl}/api/plivo/bridge/${callRow.id}`,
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
