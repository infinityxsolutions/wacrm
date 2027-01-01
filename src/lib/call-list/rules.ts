// ============================================================
// Who to call, and how soon. Pure rules, no I/O: loading is in ./load.ts.
// Nothing here is about one kind of business: forms are read by their
// answers ("this week", "5pm to 8pm"), never by their questions.
// ============================================================
import type { ChatChannel } from '@/lib/messages/unified'

export const FOLLOW_UP_STATUSES = ['no_answer', 'call_later', 'booked', 'visited', 'not_interested'] as const
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number]
/** These take the lead off the list until they write again, and stop the automatic follow-ups. */
export const CLOSED = new Set<string>(['booked', 'visited', 'not_interested'])

export const LEAD_LEVELS = ['urgent', 'ready', 'later'] as const
export type LeadLevel = (typeof LEAD_LEVELS)[number]

export type LeadReason = 'reply_ending' | 'reply_waiting' | 'asked_call' | 'asked_visit' | 'form_soon' | 'form_later' | 'qualified'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
export const REPLY_WINDOW_MS = DAY
/** With less time than this left for a free reply, the lead goes on top. */
export const ENDING_SOON_MS = 4 * HOUR
/** A wish to be called or to visit is acted on while it is fresh. */
const INTENT_FRESH_MS = 7 * DAY
const CALL_URGENT_MS = 3 * DAY

const FORM_TEXT = /filled (?:in|out) (?:your|the) form/i
const AD_TEXT = /saw your ad|can i get more info/i
const ASKS_CALL =
  /\b(call me|call back|callback|(?:please|pls|plz|can you|could you) call|(?:discuss|talk|speak)[\w ]{0,12} (?:on|over) (?:a )?(?:call|phone)|phone me|your (?:phone |contact )?number|call (?:cheyandi|chey|karo|kijiye|kariye))\b/i
const ASKS_VISIT =
  /\b(book|appointment|slots?|(?:can|want to|will|would|like to|i'?ll) (?:come|visit)|avail\w*|tomorrow|evenings?|mornings?|after \d{1,2} ?(?:am|pm)|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i
const SAYS_NO = /\b(no thanks|no thank you|not interested|not coming|no need|don'?t (?:call|message|contact)|stop)\b/i

/** People who write to sell something to the business. */
const SELLS =
  /\b((?:i|we) (?:offer|provide|help (?:businesses|brands|clinics|doctors))|(?:growth|marketing|promotion|followers?) package|\d+k? (?:views|followers|likes)|(?:video|reel|photo) (?:editing|editor)|our (?:agency|services) (?:can|include|help))\b/i

export interface FormAnswer {
  question: string
  answer: string
}

/** "this_week" -> "this week", "yes,_i'm_in_kompally" -> "yes, i'm in kompally" */
export const plain = (v: string) => v.replace(/_/g, ' ').replace(/\s+/g, ' ').trim()

export function formTiming(answers: FormAnswer[]): 'soon' | 'later' | null {
  const all = answers.map((a) => plain(a.answer).toLowerCase())
  if (all.some((a) => /^(today|tomorrow|this week|immediately|as soon as possible|asap|right away|now)\b/.test(a))) return 'soon'
  if (all.some((a) => /^(in the next|next|within|this month)\b/.test(a))) return 'later'
  return null
}

const CALL_TIME = /^(\d{1,2}) ?(am|pm) ?(?:to|-|–) ?(\d{1,2}) ?(am|pm)$/i

/** The form answer that says when to call, such as "5pm to 8pm". */
export function callTime(answers: FormAnswer[]): { label: string; from: number; to: number } | null {
  for (const a of answers) {
    const label = plain(a.answer)
    const m = CALL_TIME.exec(label)
    if (!m) continue
    const hour = (h: string, half: string) => (Number(h) % 12) + (half.toLowerCase() === 'pm' ? 12 : 0)
    return { label, from: hour(m[1]!, m[2]!), to: hour(m[3]!, m[4]!) }
  }
  return null
}

export interface PersonMessage {
  text: string
  at: string
}

export interface PersonChat {
  channel: ChatChannel
  id: string
  /** Set while nobody has answered the customer's last message. */
  waitingSince: string | null
  href: string
}

export interface PersonFacts {
  /** contact:<id>, instagram:<id> or messenger:<id> */
  key: string
  name: string | null
  phone: string | null
  interest: string | null
  source: string
  createdAt: string
  chats: PersonChat[]
  /** What they wrote, newest first. */
  messages: PersonMessage[]
  form: { at: string; answers: FormAnswer[] } | null
  qualified: boolean
  preferredTime: string | null
  /** Has a visit coming up, already bought, or is lost. */
  settled: boolean
  /** Asked not to be contacted. */
  optedOut: boolean
  followUp: { status: FollowUpStatus | null; note: string | null; at: string | null }
}

export interface CallListItem {
  key: string
  name: string | null
  phone: string | null
  interest: string | null
  source: string
  level: LeadLevel
  reasons: LeadReason[]
  /** When the free reply on the most pressing chat ends. */
  replyBy: string | null
  callTime: string | null
  callNow: boolean
  preferredTime: string | null
  said: string[]
  answers: FormAnswer[]
  lastAt: string
  chats: { channel: ChatChannel; href: string }[]
  status: FollowUpStatus | null
  note: string | null
}

const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0)

/** What the customer typed themselves, without form copies and ready-made ad messages. */
export function ownWords(messages: PersonMessage[]): PersonMessage[] {
  return messages.filter((m) => m.text.trim() && !FORM_TEXT.test(m.text) && !AD_TEXT.test(m.text))
}

/** Null when this person does not belong on the call list. */
export function toCallListItem(p: PersonFacts, now: number, localHour: number): CallListItem | null {
  if (p.optedOut || p.settled) return null
  const lastWrote = Math.max(0, ...p.messages.map((m) => time(m.at)), ...p.chats.map((c) => time(c.waitingSince)))
  const handledAt = time(p.followUp.at)
  // Someone dealt with this after the customer last wrote.
  const handled = p.followUp.status !== null && handledAt >= Math.max(lastWrote, time(p.form?.at))
  if (handled && CLOSED.has(p.followUp.status!)) return null

  const words = ownWords(p.messages)
  if (words[0] && SAYS_NO.test(words[0].text)) return null
  if (!p.form && words.some((m) => SELLS.test(m.text))) return null

  const fresh = (at: string, ms: number) => now - time(at) < ms
  const askedCall = words.find((m) => ASKS_CALL.test(m.text) && fresh(m.at, INTENT_FRESH_MS))
  const askedVisit = words.find((m) => ASKS_VISIT.test(m.text) && fresh(m.at, INTENT_FRESH_MS))
  const timing = p.form ? formTiming(p.form.answers) : null

  const open = p.chats
    .filter((c) => c.waitingSince && now - time(c.waitingSince) < REPLY_WINDOW_MS)
    .sort((a, b) => time(a.waitingSince) - time(b.waitingSince))[0]
  const replyBy = open ? time(open.waitingSince) + REPLY_WINDOW_MS : null

  const reasons: LeadReason[] = []
  if (replyBy !== null) reasons.push(replyBy - now <= ENDING_SOON_MS ? 'reply_ending' : 'reply_waiting')
  if (askedCall) reasons.push('asked_call')
  if (askedVisit) reasons.push('asked_visit')
  if (timing === 'soon') reasons.push('form_soon')
  if (p.qualified) reasons.push('qualified')
  if (timing === 'later') reasons.push('form_later')
  if (reasons.length === 0) return null

  const urgent = !handled && (replyBy !== null || (!!askedCall && fresh(askedCall.at, CALL_URGENT_MS)))
  const ready = askedCall || askedVisit || timing === 'soon' || p.qualified || replyBy !== null
  const call = p.form ? callTime(p.form.answers) : null
  return {
    key: p.key,
    name: p.name,
    phone: p.phone,
    interest: p.interest,
    source: p.source,
    level: urgent ? 'urgent' : ready ? 'ready' : 'later',
    reasons,
    replyBy: replyBy === null ? null : new Date(replyBy).toISOString(),
    callTime: call?.label ?? null,
    callNow: !!p.phone && !!call && localHour >= call.from && localHour < call.to,
    preferredTime: p.preferredTime,
    said: words.slice(0, 3).map((m) => m.text.replace(/\s+/g, ' ').trim().slice(0, 200)),
    answers: p.form?.answers ?? [],
    lastAt: new Date(Math.max(lastWrote, time(p.form?.at), time(p.createdAt))).toISOString(),
    chats: [...p.chats].sort((a, b) => time(b.waitingSince) - time(a.waitingSince)).map(({ channel, href }) => ({ channel, href })),
    status: p.followUp.status,
    note: p.followUp.note,
  }
}

const NO_DEADLINE = Number.MAX_SAFE_INTEGER

/** Urgent first, by how soon the free reply ends. Then people whose call time is now, then the newest. */
export function sortCallList(items: CallListItem[]): CallListItem[] {
  return [...items].sort(
    (a, b) =>
      LEAD_LEVELS.indexOf(a.level) - LEAD_LEVELS.indexOf(b.level) ||
      (a.level === 'urgent' ? (time(a.replyBy) || NO_DEADLINE) - (time(b.replyBy) || NO_DEADLINE) : 0) ||
      Number(b.callNow) - Number(a.callNow) ||
      time(b.lastAt) - time(a.lastAt),
  )
}

/** The last ten digits tell whether two numbers are the same, whatever the country code. */
export const phoneTail = (phone: string | null | undefined): string | null => {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits.length >= 10 ? digits.slice(-10) : null
}

/** Meta copies the filled-in form into the chat; its number ties that chat to the lead. */
export function phoneInFormText(text: string): string | null {
  const m = /phone number:\s*([+\d][\d\s-]{8,18})/i.exec(text)
  return m ? phoneTail(m[1]) : null
}
