// ============================================================
// Did this message turn us down? Clear wording only, in English, Telugu and
// Hindi (native script or typed in English letters), so a refusal is honoured
// even when the AI is off or misses it. Anything unclear returns null and is
// left to the AI, which sees the whole chat (the mark_refusal action).
//
//   hard  "stop messaging me", "not interested": no more follow-ups, ever
//   soft  "no thanks, it's ok": one gentle follow-up much later, then stop
//
// "I'll think about it" and "later" are postponing, not refusing.
// ============================================================

export type Refusal = 'soft' | 'hard'

const MAX_HARD_CHARS = 200
const MAX_SOFT_WORDS = 10

/** Lower case, no apostrophes or punctuation; letters of every script are kept. */
function clean(text: string): string {
  return text
    .replace(/^💬 Comment:\s*/, '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{M}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const STOP_ONLY = /^(please )?(stop|stop it|unsubscribe|dnd|do not disturb)( please)?$/

const HARD: readonly RegExp[] = [
  /\b(unsubscribe|leave me alone|wrong number|not interested|no interest)\b/,
  /\bstop (messaging|texting|msging|sending|contacting|disturbing|spamming)\b/,
  /\bstop (the |these |this |your )?(messages?|msgs?|texts?|spam)\b/,
  /\b(dont|do not|never)( ever| please| send| sent| me| any| more)* (messages?|msgs?|text|texts|contact|disturb)\b/,
  /\bno more (messages?|msgs?|texts?)\b/,
  // Telugu and Hindi in English letters
  /\binterest (ledu|nahi|nahin)\b/,
  /\b(messages?|msgs?) (cheyy?akandi|cheyy?oddu|cheyy?avaddu|pampakandi|pampoddu|pampavaddu|mat|band)\b/,
  // Telugu
  /(మెసేజ|సందేశ).*(చేయకండి|చెయ్యకండి|చేయొద్దు|చెయ్యొద్దు|పంపొద్దు|పంపకండి|పంపవద్దు|వద్దు)/,
  /(ఆసక్తి|ఇంట్రెస్ట్) ?లేదు/,
  // Hindi
  /(मैसेज|मेसेज|संदेश).*(मत|बंद)/,
  /(रुचि|दिलचस्पी|इंटरेस्ट) ?(नहीं|नही)/,
]

const SOFT: readonly RegExp[] = [
  /\bno (thanks|thank you|thank u|thanku|thankyou|thx|tq|ty)\b/,
  /\bno need\b(?! to\b| for\b)/,
  /\b(dont|do not) (want|need)( it| this| that| anything| any)?( thanks| thank you)?$/,
  /\bnot (needed|required|looking)\b/,
  /^no( no)? its (ok|okay|fine)\b/,
  /\b(nahi|nahin) chahiye\b/,
  /\b(zarurat|jarurat) (nahi|nahin)\b/,
  /^(vaddu|voddu|akkarledu|akkarleddu)( andi)?( thanks| thank you)?$/,
  /\bavasaram ledu\b/,
  /^(వద్దు|అక్కర్లేదు)( అండి)?$/,
  /అవసరం లేదు/,
  /(नहीं|नही) चाहिए/,
  /(ज़रूरत|जरूरत) (नहीं|नही)/,
]

/** The sentence goes on to want something else, so wording alone cannot settle it. */
const WANTS_SOMETHING = /\b(but|instead|only|call me|whatsapp me)\b/
/** A time or a wish to think: they are postponing. */
const POSTPONES =
  /\b(later|now|today|tomorrow|tonight|week|month|months|weekend|after|until|till|before|think|thinking|decide|busy|some time|more time|tarvata|taruvata|baad|sochna|soch|sochke)\b|తర్వాత|ఆలోచి|बाद|सोच/

export function detectRefusal(text: string): Refusal | null {
  const t = clean(text)
  if (!t) return null
  if (STOP_ONLY.test(t)) return 'hard'
  if (text.includes('?') || WANTS_SOMETHING.test(t) || POSTPONES.test(t)) return null
  if (t.length <= MAX_HARD_CHARS && HARD.some((re) => re.test(t))) return 'hard'
  if (t.split(' ').length <= MAX_SOFT_WORDS && SOFT.some((re) => re.test(t))) return 'soft'
  return null
}

const ACK_WORDS = new Set(
  'ok okay okey k kk thanks thank you u thankyou thanku thx tq ty sure fine great good bye night day hmm hm sir madam mam maam andi ji sare sari dhanyavadalu dhanyavaad dhanyawad shukriya theek hai thik సరే ధన్యవాదాలు ठीक है धन्यवाद शुक्रिया'.split(' '),
)

/** "ok", "thanks", a thumbs up: a goodbye after a refusal, not renewed interest. */
export function isAcknowledgement(text: string): boolean {
  if (!text.trim() || text.includes('?')) return false
  const t = clean(text)
  return t === '' || t.split(' ').every((w) => ACK_WORDS.has(w))
}
