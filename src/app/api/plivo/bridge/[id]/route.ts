import { formFields, xmlResponse } from '@/lib/plivo/webhook-request'
import { buildDialHumanXml, buildHangupXml } from '@/lib/plivo/xml'
import { loadDecryptedPlivoConfig, supabaseAdmin } from '@/lib/plivo/config'
import { startCallRecording } from '@/lib/plivo/client'

/**
 * answer_url for a BRIDGED manual call (see src/app/api/plivo/call/route.ts):
 * Plivo hits this the moment the agent's own phone picks up. At that
 * point we know a human is actually listening, so we dial the real
 * contact and <Dial> bridges the two legs' audio together — the agent
 * talks on their own phone, with their phone's own hold/mute/transfer,
 * no WebRTC/SIP softphone needed. If the agent doesn't pick up (or the
 * call goes to voicemail), Plivo never requests this URL at all and the
 * contact is simply never dialed — nothing to clean up here.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id: callId } = await params
  const fields = await formFields(req)
  const db = supabaseAdmin()

  const { data: call } = await db
    .from('calls')
    .select('id, account_id, pstn_number, status')
    .eq('id', callId)
    .maybeSingle()
  if (!call || !call.pstn_number) {
    return xmlResponse(buildHangupXml('Sorry, something went wrong setting up this call.'))
  }

  const config = await loadDecryptedPlivoConfig(call.account_id)
  if (!config || !config.plivoPhoneNumber) {
    return xmlResponse(buildHangupXml('Sorry, calling is not set up for this account.'))
  }

  // The agent just answered — persist the REAL Plivo CallUUID now. The
  // id placeCall() returned and the UI's /hangup, /dtmf and /recording
  // routes read from calls.plivo_call_uuid was only ever the
  // request_uuid from placing the call, which Plivo's per-call actions
  // don't accept; this is the first point the real one is known.
  await db
    .from('calls')
    .update({
      status: 'in_progress',
      started_at: new Date().toISOString(),
      plivo_call_uuid: fields.CallUUID || null,
    })
    .eq('id', callId)

  if (fields.CallUUID) {
    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL!
    // Recording the agent's leg captures the bridged audio of both
    // sides once <Dial> connects them — same approach as the AI
    // voice flow's own recording start. Best-effort: never block the
    // bridge over a recording failure.
    startCallRecording({
      authId: config.authId,
      authToken: config.authToken,
      callUuid: fields.CallUUID,
      callbackUrl: `${siteUrl}/api/plivo/webhook?event=recording`,
    }).catch((err) => console.error('[plivo/bridge] failed to start call recording', err))
  }

  return xmlResponse(buildDialHumanXml([call.pstn_number], config.plivoPhoneNumber))
}
