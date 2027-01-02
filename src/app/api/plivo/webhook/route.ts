import { isAiPaused, logAiActivity } from '@/lib/ai-controls/controls'
import { LINES } from '@/lib/callbacks/script'
import { callTooLong, voiceAllowed } from '@/lib/billing/caps'
import { NextResponse } from 'next/server'
import { findAccountByPlivoNumber, loadDecryptedPlivoConfig, supabaseAdmin } from '@/lib/plivo/config'
import { greetingForCall, handleVoiceTurn } from '@/lib/plivo/ai-voice'
import { buildVoiceTurnXml, buildHangupXml, buildUnavailableXml } from '@/lib/plivo/xml'
import { startCallRecording } from '@/lib/plivo/client'
import { extractCallbackRequest } from '@/lib/plivo/extract-callback'
import type { ChatMessage } from '@/lib/ai/types'
import { callbackOpening, handleCallbackTurn, type CallbackCallRow } from '@/lib/callbacks/callback-turn'
import { buildPostCallDeps } from '@/lib/callbacks/deps'
import { finalizeCallbackCall } from '@/lib/callbacks/post-call'
import { xmlResponse, formFields, recordingFields } from '@/lib/plivo/webhook-request'

/** Appends one turn to calls.ai_transcript (JSONB array), capped so a long call can't grow it unbounded. */
async function appendTranscript(
  db: ReturnType<typeof supabaseAdmin>,
  callId: string,
  turn: ChatMessage,
): Promise<ChatMessage[]> {
  const { data } = await db.from('calls').select('ai_transcript').eq('id', callId).maybeSingle()
  const transcript: ChatMessage[] = Array.isArray(data?.ai_transcript) ? data.ai_transcript : []
  const next = [...transcript, turn].slice(-20)
  await db.from('calls').update({ ai_transcript: next }).eq('id', callId)
  return next
}

/**
 * After a completed call, checks the transcript for a stated callback
 * time (see src/lib/plivo/extract-callback.ts) and, if found, creates
 * the reminder task automatically — the "auto-pick and fix the
 * reminder based on the call recording" ask. Best-effort: any failure
 * here is swallowed, never thrown, so it can't turn a successful call
 * into a broken webhook response.
 */
async function createCallbackTaskIfRequested(db: ReturnType<typeof supabaseAdmin>, callId: string) {
  try {
    const { data: call } = await db
      .from('calls')
      .select('account_id, contact_id, conversation_id, ai_transcript')
      .eq('id', callId)
      .maybeSingle()
    if (!call || !Array.isArray(call.ai_transcript) || call.ai_transcript.length === 0) return

    const extraction = await extractCallbackRequest(db, call.account_id, call.ai_transcript as ChatMessage[])
    if (!extraction?.callbackRequested || !extraction.whenIso) return

    let contactName: string | null = null
    let assignedAgent: string | null = null
    if (call.contact_id) {
      const { data: contact } = await db.from('contacts').select('name').eq('id', call.contact_id).maybeSingle()
      contactName = contact?.name ?? null
    }
    if (call.conversation_id) {
      const { data: conversation } = await db
        .from('conversations')
        .select('assigned_agent_id')
        .eq('id', call.conversation_id)
        .maybeSingle()
      assignedAgent = conversation?.assigned_agent_id ?? null
    }

    // Idempotent via the same uq_tasks_source_call unique index the
    // missed-call trigger (075) relies on — a retried hangup webhook
    // can't create a second reminder for the same call.
    await db
      .from('tasks')
      .insert({
        account_id: call.account_id,
        contact_id: call.contact_id,
        conversation_id: call.conversation_id,
        title: `Call back ${contactName ?? 'contact'}${extraction.note ? ` — ${extraction.note}` : ''}`,
        description: 'Customer asked for a callback at this time during a voice call. Auto-detected from the call transcript — double-check the recording if unsure.',
        due_at: extraction.whenIso,
        assigned_to: assignedAgent,
        source: 'call_callback_request',
        source_call_id: callId,
      })
      .select('id')
  } catch {
    // Best-effort — never let a parsing/insert failure affect the webhook.
  }
}

/**
 * Single endpoint for all three Plivo callbacks on a call, distinguished
 * by query params set when we built the URL (see src/lib/plivo/client.ts
 * placeCall and this route's own answer_url for inbound):
 *   - no `event`, no `call`    -> inbound call just rang in (answer_url)
 *   - no `event`, `call=<id>` -> next voice turn (GetInput action url)
 *   - `event=hangup`          -> call ended (hangup_url / status callback)
 */
export async function POST(req: Request) {
  const url = new URL(req.url)
  const event = url.searchParams.get('event')
  const existingCallId = url.searchParams.get('call')
  const fields = await formFields(req)
  const db = supabaseAdmin()

  if (event === 'hangup') {
    if (existingCallId) {
      const status = fields.HangupCause === 'NO_ANSWER' || fields.HangupCause === 'UNANSWERED' ? 'missed' : 'completed'
      await db
        .from('calls')
        .update({
          status,
          ended_at: new Date().toISOString(),
          duration_seconds: Number(fields.Duration ?? 0) || 0,
        })
        .eq('id', existingCallId)

      // Strategy: Reading Silent Intent / auto-pick-the-reminder — a
      // completed (answered) call's transcript may contain an explicit
      // callback request ("call me tomorrow at 5"). Missed calls already
      // get a task from the handle_missed_call trigger (075), so this
      // only runs for completed ones, and only if that trigger couldn't
      // have already claimed source_call_id — best-effort, never blocks
      // the hangup response to Plivo.
      if (status === 'completed') {
        await createCallbackTaskIfRequested(db, existingCallId)
      }

      // AI call-back calls: save the summary and quote, create a task if the AI handed over,
      // or schedule a retry when nobody answered. A no-op for every other call. Best-effort.
      try {
        await finalizeCallbackCall(buildPostCallDeps(db), existingCallId)
      } catch (err) {
        console.error('[plivo/webhook] call-back wrap-up failed', err)
      }
    }
    return new NextResponse(null, { status: 200 })
  }

  // Plivo's Record callback (see startCallRecording in src/lib/plivo/client.ts),
  // fired once the recording file is ready — independent of, and usually
  // a little after, the call's own hangup callback above. Matched by
  // Plivo's CallUUID since this callback carries no `call` query param.
  if (event === 'recording') {
    const recording = recordingFields(fields)
    if (recording) {
      await db
        .from('calls')
        .update({ recording_url: recording.url, recording_duration_seconds: recording.seconds })
        .eq('plivo_call_uuid', recording.callUuid)
    } else {
      console.warn('[plivo/webhook] a recording callback had no usable fields:', Object.keys(fields).join(', '))
    }
    return new NextResponse(null, { status: 200 })
  }

  // ---- Inbound call ringing in ----
  if (!existingCallId) {
    const toNumber = fields.To
    const fromNumber = fields.From
    const plivoCallUuid = fields.CallUUID

    const lookup = toNumber ? await findAccountByPlivoNumber(toNumber) : null
    if (!lookup) {
      // No account owns this number (misconfiguration, or a number
      // ported away) — tell the caller rather than silently drop.
      return xmlResponse(buildUnavailableXml())
    }

    const { data: callRow, error } = await db
      .from('calls')
      .insert({
        account_id: lookup.accountId,
        phone_number_id: toNumber,
        provider: 'plivo',
        direction: 'inbound',
        status: 'in_progress',
        pstn_number: fromNumber,
        plivo_call_uuid: plivoCallUuid,
        started_at: new Date().toISOString(),
      })
      .select('id')
      .single()
    if (error || !callRow) {
      console.error('[plivo/webhook] failed to create inbound call row', error)
      return xmlResponse(buildUnavailableXml())
    }

    if (!lookup.config.aiVoiceEnabled || (await isAiPaused(db, lookup.accountId))) {
      // AI voice is off for this account — ring the signed-in team
      // instead of answering with AI. (Which numbers to ring is a
      // follow-up: for now this tells the caller to use WhatsApp,
      // same as the "no AI configured" fallback, rather than guessing
      // at a PSTN number to forward to.)
      return xmlResponse(buildUnavailableXml())
    }

    // The plan's voice minutes: once they are used up, the AI no longer answers.
    if (!(await voiceAllowed(db, lookup.accountId))) {
      await logAiActivity(db, { accountId: lookup.accountId, channel: 'call', kind: 'blocked', detail: "An inbound call was not answered: this month's plan voice minutes are used up" })
      return xmlResponse(buildUnavailableXml())
    }

    const greeting = await greetingForCall(db, lookup.accountId, 'inbound')
    if (!greeting) {
      return xmlResponse(buildUnavailableXml())
    }

    await appendTranscript(db, callRow.id, { role: 'assistant', content: greeting.speakText })

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!

    // Start recording in the background (doesn't block the AI from
    // answering/speaking — see startCallRecording's docs). Best-effort:
    // a recording failure here must never break the call itself.
    startCallRecording({
      authId: lookup.config.authId,
      authToken: lookup.config.authToken,
      callUuid: plivoCallUuid,
      callbackUrl: `${siteUrl}/api/plivo/webhook?event=recording`,
    }).catch((err) => console.error('[plivo/webhook] failed to start call recording', err))

    return xmlResponse(
      buildVoiceTurnXml({
        speakText: greeting.speakText,
        actionUrl: `${siteUrl}/api/plivo/webhook?call=${callRow.id}`,
      }),
    )
  }

  // ---- Subsequent voice turn ----
  // Plivo POSTs the recognized transcript as `Speech` (see
  // https://docs.plivo.com/docs/voice/xml/input.md — "Parameters POSTed
  // to the Action URL"). There is no `SpeechText` field; reading that
  // name meant callerSpeech was always empty, so every call fell into
  // the "caller said nothing" branch below and hung up right after the
  // greeting with "Thanks for calling, goodbye" even when the caller
  // was mid-sentence. Confirmed live Dec 2026 on the Gloss Garage number.
  const callerSpeech = fields.Speech ?? ''
  // Never the words themselves: only whether speech recognition returned anything, and how sure it was.
  if ('InputType' in fields || 'Speech' in fields) {
    console.log(`[plivo/webhook] call ${existingCallId}: heard ${callerSpeech.trim().length} characters, confidence ${fields.SpeechConfidenceScore ?? 'n/a'}`)
  }
  const { data: callRow } = await db
    .from('calls')
    .select('id, account_id, contact_id, ai_transcript, callback_attempt_id, ai_state, started_at, created_at')
    .eq('id', existingCallId)
    .maybeSingle()
  if (!callRow) return xmlResponse(buildUnavailableXml())

  const transcriptSoFar: ChatMessage[] = Array.isArray(callRow.ai_transcript) ? callRow.ai_transcript : []

  if (!callerSpeech.trim()) {
    // Empty SpeechText means one of two very different things, and
    // they must not be handled the same way:
    //  - an OUTBOUND call's answer_url is built with `?call=<id>`
    //    already attached (see /api/plivo/call), so its very first
    //    "the callee just picked up" callback lands HERE, not in the
    //    "Inbound call ringing in" branch below — and that callback
    //    never carries SpeechText at all. Treating it as "caller said
    //    nothing" made every outbound call skip the AI greeting
    //    entirely and hang up immediately with "Thanks for calling,
    //    goodbye" — which is the bug reported Dec 2026.
    //  - a true no-speech GetInput retry (nobody spoke) — this is the
    //    real "give up" case, and only applies once a greeting has
    //    already been appended to the transcript.
    if (transcriptSoFar.length === 0) {
      // The account-wide pause switch stops AI calls before the first word.
      if (await isAiPaused(db, callRow.account_id)) return xmlResponse(buildUnavailableXml())
      const config = await loadDecryptedPlivoConfig(callRow.account_id)
      // An AI call-back opens with its own fixed script: it says it is an AI, why it is calling and
      // the benefit of talking to it. Every other outbound call keeps the generic greeting.
      const greeting = callRow.callback_attempt_id
        ? { speakText: await callbackOpening(db, callRow as CallbackCallRow), shouldHangup: false }
        : await greetingForCall(db, callRow.account_id, 'outbound')
      if (!greeting) return xmlResponse(buildUnavailableXml())

      await appendTranscript(db, callRow.id, { role: 'assistant', content: greeting.speakText })

      const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!
      if (fields.CallUUID) {
        // /api/plivo/call stores Plivo's request_uuid at placement time
        // (the only id it has before the call is answered), which is a
        // different value from the call's real CallUUID — the one
        // Plivo's own per-call actions (hangup, DTMF, recording
        // pause/resume) actually require. This is the first point an
        // outbound leg's real CallUUID is known, so persist it now;
        // without this the UI's End call / dialer / pause-recording
        // buttons would be targeting the wrong id for every outbound
        // AI call.
        await db.from('calls').update({ plivo_call_uuid: fields.CallUUID }).eq('id', callRow.id)
      }
      if (config && fields.CallUUID) {
        // Outbound calls skipped this entirely before — only the
        // inbound branch below ever started a recording.
        startCallRecording({
          authId: config.authId,
          authToken: config.authToken,
          callUuid: fields.CallUUID,
          callbackUrl: `${siteUrl}/api/plivo/webhook?event=recording`,
        }).catch((err) => console.error('[plivo/webhook] failed to start call recording (outbound)', err))
      }

      return xmlResponse(
        buildVoiceTurnXml({
          speakText: greeting.speakText,
          actionUrl: `${siteUrl}/api/plivo/webhook?call=${callRow.id}`,
        }),
      )
    }

    // Plivo's own fallback <Speak>+retry already fired once in the
    // prior turn's XML; a second empty turn means the caller hung up
    // or gave up — end gracefully rather than looping forever.
    return xmlResponse(buildHangupXml('Thanks for calling, goodbye.'))
  }

  const transcript = transcriptSoFar
  await appendTranscript(db, callRow.id, { role: 'user', content: callerSpeech })

  // Paused in the middle of a call: say so politely and end it. The AI says nothing more.
  if (await isAiPaused(db, callRow.account_id)) {
    await logAiActivity(db, { accountId: callRow.account_id, channel: 'call', kind: 'blocked', detail: 'A call was ended because the AI is paused', contactId: callRow.contact_id })
    return xmlResponse(buildHangupXml(LINES.noAi))
  }

  // One call never runs past the per-call limit.
  if (callTooLong((callRow.started_at ?? callRow.created_at) as string | null)) {
    await logAiActivity(db, { accountId: callRow.account_id, channel: 'call', kind: 'blocked', detail: 'A call was wrapped up at the per-call time limit', contactId: callRow.contact_id })
    return xmlResponse(buildHangupXml("I'm sorry, I have to wrap up now. Our team will follow up with you shortly. Thank you!"))
  }

  const turn = callRow.callback_attempt_id
    ? await handleCallbackTurn({ db, call: callRow as CallbackCallRow, transcript, callerSpeech }).then((t) => ({
        speakText: t.speak,
        shouldHangup: t.hangup,
      }))
    : await handleVoiceTurn({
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

  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!
  return xmlResponse(
    buildVoiceTurnXml({
      speakText: turn.speakText,
      actionUrl: `${siteUrl}/api/plivo/webhook?call=${callRow.id}`,
    }),
  )
}
