/**
 * Minimal PlivoXML builders — Plivo's call-flow instructions are a
 * small XML dialect (Speak / GetInput / Dial / Record / Hangup), not
 * freeform. Only the elements this app's voice flow actually uses are
 * implemented; see https://www.plivo.com/docs/voice/xml/ for the rest
 * if the flow grows (e.g. <Record> for voicemail, <Conference>).
 */

/**
 * AI-generated speech text often contains "smart" punctuation (em/en
 * dashes, curly quotes) that plain ASCII-oriented XML/TTS pipelines can
 * mishandle. Normalize to safe ASCII equivalents before escaping, since
 * Plivo has rejected a response containing a raw em dash as invalid XML.
 */
function normalizeSpeechPunctuation(s: string): string {
  return s
    .replace(/[–—]/g, ', ') // en dash, em dash
    .replace(/[‘’]/g, "'") // curly single quotes
    .replace(/[“”]/g, '"') // curly double quotes
    .replace(/…/g, '...') // ellipsis
}

function escapeXml(s: string): string {
  return normalizeSpeechPunctuation(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export interface SpeakOptions {
  voice?: string
  language?: string
}

/**
 * <Speak> the AI's reply, then <GetInput> the caller's next utterance
 * via Plivo's built-in ASR, POSTing the recognized speech to
 * `actionUrl` (our webhook) for the next turn. `hint` nudges Plivo's
 * speech recognizer toward domain vocabulary (business name, "pricing",
 * "warranty" etc.) the same way the WhatsApp AI agent's knowledge base
 * already biases text replies.
 */
export function buildVoiceTurnXml(args: {
  speakText: string
  actionUrl: string
  hint?: string
  voice?: SpeakOptions
}): string {
  const voice = args.voice?.voice ?? 'Polly.Aditi'
  const language = args.voice?.language ?? 'en-IN'
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Speak voice="${escapeXml(voice)}" language="${escapeXml(language)}">${escapeXml(
      args.speakText,
    )}</Speak>`,
    // Plivo's real GetInput attributes are `hints` (not `speechHints`) and
    // `executionTimeout`/`speechEndTimeout` — there is no `timeout`
    // attribute on GetInput (that belongs to GetDigits); an unknown
    // attribute is simply ignored, it doesn't error, so this silently
    // never applied the hint boost or the intended wait time.
    // speechModel="phone_call" selects Plivo's ASR model tuned for
    // telephony-quality (narrowband) audio instead of the default model,
    // which appears tuned for other input — live calls were still coming
    // back with an empty `Speech` field even after the field-name fix and
    // the hints/timeout attribute fixes, consistent with the ASR itself
    // failing to transcribe phone audio rather than an app-side bug.
    `  <GetInput inputType="speech" action="${escapeXml(args.actionUrl)}" method="POST"` +
      (args.hint ? ` hints="${escapeXml(args.hint)}"` : '') +
      ` language="${escapeXml(language)}" speechModel="phone_call" speechEndTimeout="3" executionTimeout="8">`,
    '  </GetInput>',
    // Falls through here only if the caller says nothing at all —
    // repeat once rather than silently hanging up on background noise.
    `  <Speak voice="${escapeXml(voice)}" language="${escapeXml(language)}">Sorry, I didn't catch that. Could you say that again?</Speak>`,
    `  <GetInput inputType="speech" action="${escapeXml(args.actionUrl)}" method="POST" language="${escapeXml(language)}" speechModel="phone_call" speechEndTimeout="3" executionTimeout="8">`,
    '  </GetInput>',
    '  <Hangup/>',
    '</Response>',
  ].join('\n')
}

/** Final turn: speak the closing line, then end the call. */
export function buildHangupXml(speakText: string, voice?: SpeakOptions): string {
  const v = voice?.voice ?? 'Polly.Aditi'
  const language = voice?.language ?? 'en-IN'
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Speak voice="${escapeXml(v)}" language="${escapeXml(language)}">${escapeXml(speakText)}</Speak>`,
    '  <Hangup/>',
    '</Response>',
  ].join('\n')
}

/**
 * Ring the agent's browser softphone (a Plivo Endpoint) first; only if
 * that leg doesn't connect does the call continue to AI. Uses `action`
 * + `redirect="true"` (Plivo's sequential-dialing pattern) rather than
 * just letting the Dial fall through to the next element — a fall-
 * through would also run after an ANSWERED call ends (agent picked up,
 * talked, hung up), wrongly handing a finished call to the AI greeting.
 * The action URL below must inspect DialStatus/DialBLegStatus del and
 * only continue to AI on a status other than 'completed'.
 */
export function buildDialEndpointThenContinueXml(args: {
  endpointUsername: string
  actionUrl: string
  callerId: string
  ringSeconds?: number
}): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Dial action="${escapeXml(args.actionUrl)}" method="POST" redirect="true" timeout="${args.ringSeconds ?? 20}" callerId="${escapeXml(args.callerId)}">`,
    `    <User>${escapeXml(args.endpointUsername)}@phone.plivo.com</User>`,
    '  </Dial>',
    '</Response>',
  ].join('\n')
}

/** Inbound call, AI voice OFF: ring the whole team's phones instead of answering with AI. */
export function buildDialHumanXml(numbers: string[], callerId: string): string {
  const numberTags = numbers.map((n) => `    <Number>${escapeXml(n)}</Number>`).join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    `  <Dial callerId="${escapeXml(callerId)}" timeout="30">`,
    numberTags,
    '  </Dial>',
    '</Response>',
  ].join('\n')
}

/** No AI config and no fallback numbers on file — tell the caller rather than silently drop. */
export function buildUnavailableXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    '  <Speak voice="Polly.Aditi" language="en-IN">Sorry, no one is available to take your call right now. Please try again later or send us a WhatsApp message.</Speak>',
    '  <Hangup/>',
    '</Response>',
  ].join('\n')
}
