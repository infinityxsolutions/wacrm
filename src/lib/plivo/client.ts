/**
 * Thin Plivo REST API client.
 *
 * Plivo's voice API is plain HTTPS + Basic Auth (Auth ID / Auth Token) —
 * no SDK dependency needed for the handful of calls this app makes
 * (place an outbound call, hang up, fetch account info for the
 * "Test connection" button). Mirrors the hand-rolled-fetch style of
 * src/lib/whatsapp/meta-api.ts rather than pulling in the `plivo` npm
 * package for three endpoints.
 */

const PLIVO_API_BASE = 'https://api.plivo.com/v1/Account'

export class PlivoApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message)
    this.name = 'PlivoApiError'
  }
}

function authHeader(authId: string, authToken: string): string {
  return 'Basic ' + Buffer.from(`${authId}:${authToken}`).toString('base64')
}

async function plivoFetch(
  authId: string,
  authToken: string,
  path: string,
  init: RequestInit = {},
): Promise<unknown> {
  const res = await fetch(`${PLIVO_API_BASE}/${authId}${path}`, {
    ...init,
    headers: {
      Authorization: authHeader(authId, authToken),
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : null
  if (!res.ok) {
    throw new PlivoApiError(
      (body as { error?: string } | null)?.error ?? `Plivo API error (${res.status})`,
      res.status,
      body,
    )
  }
  return body
}

/** Used by the Settings "Test connection" button — fails fast on a bad Auth ID/Token pair. */
export async function verifyPlivoAccount(
  authId: string,
  authToken: string,
): Promise<{ name: string; cashCredits: string }> {
  const data = (await plivoFetch(authId, authToken, '/')) as {
    name?: string
    cash_credits?: string
  }
  return { name: data.name ?? authId, cashCredits: data.cash_credits ?? '0' }
}

export interface PlaceCallArgs {
  authId: string
  authToken: string
  from: string
  to: string
  /** Absolute URL Plivo requests for call-flow XML once the call is answered. */
  answerUrl: string
  /** Absolute URL Plivo POSTs call-status events to (ringing/in_progress/completed etc). */
  hangupUrl: string
}

/** Places an outbound PSTN call. Returns Plivo's own call UUID (distinct from our `calls.id`). */
export async function placeCall(args: PlaceCallArgs): Promise<{ requestUuid: string }> {
  const data = (await plivoFetch(args.authId, args.authToken, '/Call/', {
    method: 'POST',
    body: JSON.stringify({
      from: args.from,
      to: args.to,
      answer_url: args.answerUrl,
      answer_method: 'POST',
      hangup_url: args.hangupUrl,
      hangup_method: 'POST',
    }),
  })) as { request_uuid?: string }
  if (!data.request_uuid) {
    throw new PlivoApiError('Plivo did not return a request_uuid', 502, data)
  }
  return { requestUuid: data.request_uuid }
}

/** Hangs up a live call leg (used by an agent's "end call" button in the UI). */
export async function hangupCall(authId: string, authToken: string, callUuid: string): Promise<void> {
  await plivoFetch(authId, authToken, `/Call/${callUuid}/`, { method: 'DELETE' })
}

/**
 * Starts recording a live call leg in the background. This runs in
 * parallel with the answer_url's <GetInput> conversation flow (unlike
 * the XML <Record> verb, which would block speech capture), so it's
 * fired once right after a call is answered rather than built into
 * the Answer XML. Plivo POSTs the finished recording's URL/duration to
 * `callbackUrl` once the call ends — see the webhook's `event=recording`
 * branch. Failures here are caller's responsibility to swallow: a
 * recording that doesn't start should never stop the AI from answering.
 */
export async function startCallRecording(args: {
  authId: string
  authToken: string
  callUuid: string
  callbackUrl: string
}): Promise<void> {
  await plivoFetch(args.authId, args.authToken, `/Call/${args.callUuid}/Record/`, {
    method: 'POST',
    body: JSON.stringify({
      file_format: 'mp3',
      callback_url: args.callbackUrl,
      callback_method: 'POST',
    }),
  })
}

/**
 * Pauses/resumes the in-progress recording on a live call leg — the
 * closest Plivo equivalent to a "pause call" button. There is no
 * telephony hold here: this call flow is Plivo's turn-based
 * Speak/GetInput loop answering the PSTN leg directly, not a softphone
 * bridging an agent's own audio, so there is no second leg to put on
 * hold or mute — pausing/resuming the recording is the only thing this
 * architecture can actually do mid-call. See
 * https://www.plivo.com/docs/voice/api/call-recording/#pause-recording
 */
export async function pauseRecording(authId: string, authToken: string, callUuid: string): Promise<void> {
  await plivoFetch(authId, authToken, `/Call/${callUuid}/Record/Pause/`, { method: 'POST' })
}

export async function resumeRecording(authId: string, authToken: string, callUuid: string): Promise<void> {
  await plivoFetch(authId, authToken, `/Call/${callUuid}/Record/Resume/`, { method: 'POST' })
}

/**
 * Sends DTMF tones into a live call leg — what a numeric dialer pad
 * needs to work mid-call (entering an extension, navigating an IVR
 * menu on an outbound call). `digits` accepts 0-9, *, #, and Plivo's
 * comma for a pause between tones.
 * https://www.plivo.com/docs/voice/api/call-feature/#send-digits
 */
export async function sendDigits(
  authId: string,
  authToken: string,
  callUuid: string,
  digits: string,
): Promise<void> {
  await plivoFetch(authId, authToken, `/Call/${callUuid}/DTMF/`, {
    method: 'POST',
    body: JSON.stringify({ digits }),
  })
}
