import { NextResponse } from 'next/server'
import {
  findAccountByPlivoWhatsappNumber,
  supabaseAdmin,
} from '@/lib/plivo/config'
import { greetingForCall, handleVoiceTurn } from '@/lib/plivo/ai-voice'
import {
  buildVoiceTurnXml,
  buildHangupXml,
  buildUnavailableXml,
  buildDialEndpointThenContinueXml,
} from '@/lib/plivo/xml'
import { startCallRecording } from '@/lib/plivo/client'
import {
  xmlResponse,
  formFields,
  appendTranscript,
  createCallbackTaskIfRequested,
} from '@/lib/plivo/call-webhook-shared'
import type { ChatMessage } from '@/lib/ai/types'

/**
 * Answer URL for Plivo's WhatsApp Calling (set on the WhatsApp number
 * itself in Plivo console -> WhatsApp -> Numbers -> Configure Number,
 * separate from the PSTN Answer URL on /api/plivo/webhook). Same three-
 * callback shape as the PSTN route (inbound ring / voice turn / hangup),
 * plus one more: `event=dial-complete`, the `action` callback from
 * buildDialEndpointThenContinueXml once the agent's browser leg ends.
 *
 * Call flow for an inbound WhatsApp voice call:
 *   1. Ring in -> if the account has an active agent Endpoint, Dial it
 *      (ring the agent's browser softphone) with an `action` callback.
 *      No Endpoint configured -> skip straight to the AI greeting (3).
 *   2. action callback fires when that Dial leg ends. DialStatus/
 *      DialBLegStatus != 'completed' (no-answer/busy/failed) -> fall
 *      through to the AI greeting (3), mark routed_to='ai'. Otherwise
 *      the agent answered and the call already happened -> just
 *      mark routed_to='agent' and end (empty Response).
 *   3. AI greeting + GetInput loop -> identical to the PSTN flow
 *      (src/lib/plivo/ai-voice.ts), reused as-is.
 */
export async function POST(req: Request) {
  const url = new URL(req.url)
  const event = url.searchParams.get('event')
  const existingCallId = url.searchParams.get('call')
  const fields = await formFields(req)
  const db = supabaseAdmin()
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!

  if (event === 'hangup') {
    if (existingCallId) {
      const status =
        fields.HangupCause === 'NO_ANSWER' || fields.HangupCause === 'UNANSWERED' ? 'missed' : 'completed'
      await db
        .from('calls')
        .update({
          status,
          ended_at: new Date().toISOString(),
          duration_seconds: Number(fields.Duration ?? 0) || 0,
        })
        .eq('id', existingCallId)
      if (status === 'completed') {
        await createCallbackTaskIfRequested(db, existingCallId)
      }
    }
    return new NextResponse(null, { status: 200 })
  }

  if (event === 'recording') {
    const plivoCallUuid = fields.CallUUID
    const recordingUrl = fields.RecordUrl || fields.RecordingUrl
    const recordingDuration = Number(fields.RecordingDuration ?? fields.Duration ?? 0) || 0
    if (plivoCallUuid && recordingUrl) {
      await db
        .from('calls')
        .update({ recording_url: recordingUrl, recording_duration_seconds: recordingDuration })
        .eq('plivo_call_uuid', plivoCallUuid)
    }
    return new NextResponse(null, { status: 200 })
  }

  // ---- Agent Dial leg ended — decide whether to fall through to AI ----
  if (event === 'dial-complete' && existingCallId) {
    // Plivo's dial-status callback field is DialStatus (whole-Dial
    // outcome: completed/busy/no-answer/failed); DialBLegStatus also
    // exists on some payloads for the specific B-leg — check both so a
    // genuinely answered-and-talked call is never misrouted into the AI
    // greeting after the fact.
    const dialStatus = fields.DialStatus || fields.DialBLegStatus || ''
    if (dialStatus === 'completed') {
      await db.from('calls').update({ routed_to: 'agent' }).eq('id', existingCallId)
      return xmlResponse(buildHangupXml('Thanks for calling, goodbye.'))
    }

    const { data: callRow } = await db
      .from('calls')
      .select('id, account_id')
      .eq('id', existingCallId)
      .maybeSingle()
    if (!callRow) return xmlResponse(buildUnavailableXml())

    await db.from('calls').update({ routed_to: 'ai' }).eq('id', callRow.id)
    const greeting = await greetingForCall(db, callRow.account_id)
    if (!greeting) return xmlResponse(buildUnavailableXml())
    await appendTranscript(db, callRow.id, { role: 'assistant', content: greeting.speakText })
    return xmlResponse(
      buildVoiceTurnXml({
        speakText: greeting.speakText,
        actionUrl: `${siteUrl}/api/plivo/whatsapp-webhook?call=${callRow.id}`,
      }),
    )
  }

  // ---- Inbound WhatsApp call ringing in ----
  if (!existingCallId) {
    const toNumber = fields.To
    const fromNumber = fields.From
    const plivoCallUuid = fields.CallUUID

    const lookup = toNumber ? await findAccountByPlivoWhatsappNumber(toNumber) : null
    if (!lookup) {
      return xmlResponse(buildUnavailableXml())
    }

    const { data: callRow, error } = await db
      .from('calls')
      .insert({
        account_id: lookup.accountId,
        phone_number_id: toNumber,
        provider: 'plivo_whatsapp',
        direction: 'inbound',
        status: 'in_progress',
        pstn_number: fromNumber,
        plivo_call_uuid: plivoCallUuid,
        started_at: new Date().toISOString(),
      })
      .select('id')
      .single()
    if (error || !callRow) {
      console.error('[plivo/whatsapp-webhook] failed to create inbound call row', error)
      return xmlResponse(buildUnavailableXml())
    }

    // Start recording in the background regardless of which leg answers.
    startCallRecording({
      authId: lookup.config.authId,
      authToken: lookup.config.authToken,
      callUuid: plivoCallUuid,
      callbackUrl: `${siteUrl}/api/plivo/whatsapp-webhook?event=recording`,
    }).catch((err) => console.error('[plivo/whatsapp-webhook] failed to start call recording', err))

    // Ring the agent's browser first, if one is registered for this
    // account. (Picking *which* agent when several are online — e.g.
    // round-robin, or ring all simultaneously — is a follow-up; for now
    // this dials whichever single active Endpoint exists.)
    const { data: endpointRow } = await db
      .from('plivo_endpoints')
      .select('endpoint_username')
      .eq('account_id', lookup.accountId)
      .eq('is_active', true)
      .limit(1)
      .maybeSingle()

    if (endpointRow?.endpoint_username) {
      return xmlResponse(
        buildDialEndpointThenContinueXml({
          endpointUsername: endpointRow.endpoint_username,
          actionUrl: `${siteUrl}/api/plivo/whatsapp-webhook?event=dial-complete&call=${callRow.id}`,
          callerId: fromNumber || toNumber,
        }),
      )
    }

    // No agent softphone configured — go straight to the AI, same as
    // the PSTN flow when ai_voice_enabled is on.
    if (!lookup.config.aiVoiceEnabled) {
      return xmlResponse(buildUnavailableXml())
    }
    await db.from('calls').update({ routed_to: 'ai' }).eq('id', callRow.id)
    const greeting = await greetingForCall(db, lookup.accountId)
    if (!greeting) return xmlResponse(buildUnavailableXml())
    await appendTranscript(db, callRow.id, { role: 'assistant', content: greeting.speakText })
    return xmlResponse(
      buildVoiceTurnXml({
        speakText: greeting.speakText,
        actionUrl: `${siteUrl}/api/plivo/whatsapp-webhook?call=${callRow.id}`,
      }),
    )
  }

  // ---- Subsequent voice turn (AI loop) — identical to the PSTN route ----
  const callerSpeech = fields.Speech ?? ''
  const { data: callRow } = await db
    .from('calls')
    .select('id, account_id, contact_id, ai_transcript')
    .eq('id', existingCallId)
    .maybeSingle()
  if (!callRow) return xmlResponse(buildUnavailableXml())

  const transcriptSoFar: ChatMessage[] = Array.isArray(callRow.ai_transcript) ? callRow.ai_transcript : []

  if (!callerSpeech.trim()) {
    if (transcriptSoFar.length === 0) {
      // Shouldn't normally happen here (the greeting that starts the AI
      // leg is always sent together with its own first GetInput by the
      // branches above) — fail safe rather than loop silently.
      return xmlResponse(buildHangupXml('Sorry, something went wrong. Please try again.'))
    }
    return xmlResponse(buildHangupXml('Thanks for calling, goodbye.'))
  }

  const transcript = transcriptSoFar
  await appendTranscript(db, callRow.id, { role: 'user', content: callerSpeech })

  const turn = await handleVoiceTurn({
    db,
    accountId: callRow.account_id,
    callId: callRow.id,
    contactId: callRow.contact_id,
    transcript,
    callerSpeech,
  })

  await appendTranscript(db, callRow.id, { role: 'assistant', content: turn.speakText })

  if (turn.shouldHangup) {
    return xmlResponse(buildHangupXml(turn.speakText))
  }

  return xmlResponse(
    buildVoiceTurnXml({
      speakText: turn.speakText,
      actionUrl: `${siteUrl}/api/plivo/whatsapp-webhook?call=${callRow.id}`,
    }),
  )
}
