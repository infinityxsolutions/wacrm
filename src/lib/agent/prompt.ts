import type { AgentMenu } from './menu'
import type { QualField } from './qualification'

export interface OutputFormatOptions {
  /** Qualification questions the owner set up; adds save_answer and ready_to_book. */
  fields?: readonly QualField[]
  /** The channel already knows the customer's number (WhatsApp): no capture_phone, no notes. */
  knownPhone?: boolean
  /** Appointment booking is on; adds book_appointment. */
  booking?: boolean
}

/** The only way the AI may answer: a JSON decision, which our code validates. */
export function outputFormat(menu?: AgentMenu, opts: OutputFormatOptions = {}): string {
  const fields = opts.fields ?? []
  const lines = [
    'Answer with ONE JSON object and nothing else, in this exact shape:',
    '{"reply": "text to send to the customer", "actions": []}',
    'Allowed actions (use [] when none apply; never invent other actions):',
  ]
  if (!opts.knownPhone) {
    lines.push(
      '- {"type":"capture_phone","phone":"<the phone number exactly as the customer wrote it>"} only when the customer has given a phone number in their messages.',
      '- {"type":"add_note","text":"<one useful fact for the team, 200 characters at most, e.g. the car model and the service wanted>"}',
    )
  }
  lines.push(
    '- {"type":"handoff","reason":"<why a person should take over>"} when you cannot help, the customer asks for a person, or they are upset. Then leave "reply" empty.',
  )
  lines.push(
    '- {"type":"mark_refusal","level":"<soft or hard>"} when the customer turns us down, judged from the whole chat and not the words alone. "soft": a polite no such as "no thanks, it is ok". "hard": they ask us to stop messaging or say clearly they are not interested. If unsure, use "soft". Do NOT use it when they are postponing, say no to only one question, time or treatment, or just have nothing more to ask. Still write a short, kind "reply" and do not try to change their mind.',
  )
  if (menu && menu.tags.length > 0) {
    lines.push(
      `- {"type":"tag_contact","tag":"<one of: ${menu.tags.map((t) => JSON.stringify(t.name)).join(', ')}>"} to label the customer when it clearly fits. Use only a name from that list.`,
    )
  }
  if (menu && menu.stages.length > 0) {
    lines.push(
      `- {"type":"move_deal","stage":"<one of: ${menu.stages.map((s) => JSON.stringify(s.name)).join(', ')}>"} to move the customer's deal forward when the conversation has genuinely reached that stage. Use only a name from that list; never move a deal backwards without a clear reason.`,
    )
  }
  if (fields.length > 0) {
    lines.push(
      `- {"type":"save_answer","field":"<one of: ${fields.map((f) => JSON.stringify(f.key)).join(', ')}>","value":"<what the customer said, as they said it>"} when the customer has just told you the answer to one of the questions. Save only what they actually said, never a guess. For a choice question the value must be one of its options; for a yes/no question it must be yes or no.`,
      '- {"type":"ready_to_book"} when the customer clearly says they want to book, come in, or buy.',
    )
  }
  if (opts.booking) {
    lines.push(
      '- {"type":"book_appointment","slot":"<YYYY-MM-DD HH:MM, a start time from the free list>","service":"<the service, 80 characters at most>"} only after the customer has clearly chosen a time that is on the free list. Never book any other time.',
    )
  }
  return lines.join('\n')
}

/** The base contract (no CRM actions), kept for callers and tests that need the plain text. */
export const OUTPUT_FORMAT = outputFormat()
