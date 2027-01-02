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
 * The last sentence on its own, when it is short enough to be the question the caller answers.
 * Only that sentence is spoken while listening: the rest (on a call-back, that this is an AI and
 * that the call may be recorded) is always heard in full, even if the caller says "hello?" over it.
 */
export function splitLastSentence(text: string): { before: string; last: string } {
  const t = text.trim()
  const m = /^([\s\S]*[.!?])\s+([^.!?]{2,120}[.!?]?)$/.exec(t)
  return m ? { before: m[1]!, last: m[2]! } : { before: '', last: t }
}

/**
 * Speaks the AI's reply, then listens through Plivo's speech recognition and POSTs what was heard
 * to `actionUrl` for the next turn. `hint` nudges recognition toward the business's own words.
 *
 * speechModel: Plivo's recogniser has no "phone_call" model for Indian English (Google's V1 table
 * lists it for neither en-IN, hi-IN nor te-IN). With it, no call from December 2026 to January 2027
 * ever returned a word. "command_and_search" covers every language and suits short spoken answers.
 * The question sits inside <GetInput>, as in Plivo's own speech examples, so listening has started
 * by the time the caller answers. speechEndTimeout must be 2-10, executionTimeout 5-60.
 */
export function buildVoiceTurnXml(args: {
  speakText: string
  actionUrl: string
  hint?: string
  voice?: SpeakOptions
}): string {
  const voice = escapeXml(args.voice?.voice ?? 'Polly.Aditi')
  const language = escapeXml(args.voice?.language ?? 'en-IN')
  const speak = (text: string) => `<Speak voice="${voice}" language="${language}">${escapeXml(text)}</Speak>`
  const listen = (prompt: string) =>
    [
      `  <GetInput inputType="speech" action="${escapeXml(args.actionUrl)}" method="POST"` +
        (args.hint ? ` hints="${escapeXml(args.hint)}"` : '') +
        ` language="${language}" speechModel="command_and_search" speechEndTimeout="2" executionTimeout="20">`,
      `    ${speak(prompt)}`,
      '  </GetInput>',
    ].join('\n')
  const { before, last } = splitLastSentence(args.speakText)
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Response>',
    ...(before ? [`  ${speak(before)}`] : []),
    listen(last),
    // Reached only when nothing was heard: ask once more, then say goodbye instead of just cutting off.
    listen("Sorry, I didn't catch that. Could you say that again?"),
    `  ${speak('I could not hear you. Please send us a message on WhatsApp. Goodbye.')}`,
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
