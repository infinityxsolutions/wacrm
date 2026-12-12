// ============================================================
// "Don't call me". Checked on everything the caller says before the AI model
// sees it, so an opt-out never depends on the model noticing it. A request to
// be called at another time ("not now, call me after 5") is NOT an opt-out.
// ============================================================

const STRONG =
  /\b(stop (calling|ringing|phoning|disturbing)|never (call|phone|ring)|remove (my|this) (number|name)|unsubscribe|not interested|do not disturb|dnd|leave me alone|wrong number)\b/
const MILD =
  /\b(do not|don'?t|dont|no more|please do not|please don'?t)\b.{0,16}\b(call|calling|phone|ring|disturb|contact)\b/
const HINDI = /\b(call|calling|phone|fone)\b.{0,12}\b(mat|nahi|nahin|band)\b|\b(mat|nahi|nahin)\b.{0,10}\b(call|phone|fone)\b/
const RESCHEDULE =
  /\b(later|tomorrow|tonight|after|evening|morning|afternoon|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|at \d|\d ?(am|pm)|in an hour|in \d+ (minutes|mins|hours))\b/

function clean(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** True when the caller is asking not to be called again. */
export function wantsNoCall(text: string): boolean {
  const t = clean(text)
  if (!t) return false
  if (STRONG.test(t)) return true
  if (MILD.test(t) || HINDI.test(t)) return !RESCHEDULE.test(t)
  return false
}

const STOP_REPLY = /^(stop|stop calling|unsubscribe|do not call|dont call|don'?t call|no calls|dnd)$/

/** True for a bare reply such as "STOP", the word the call-back message tells people to send. */
export function isStopReply(text: string): boolean {
  return STOP_REPLY.test(clean(text))
}

/** A WhatsApp reply that means "do not call me": a bare STOP, or any of the phrases `wantsNoCall` knows. */
export function isCallOptOutMessage(text: string): boolean {
  return isStopReply(text) || wantsNoCall(text)
}
