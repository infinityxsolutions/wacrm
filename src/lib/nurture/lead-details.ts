import type { SupabaseClient } from '@supabase/supabase-js'
import type { NudgeKind } from './engine'
import {
  FOLLOW_UP_TEMPLATES,
  pickFollowUpTemplate,
  type FollowUpTemplate,
  type LeadDetails,
  type TemplateRow,
} from './whatsapp-templates'

const MAX_DETAIL = 60
const SERVICE_KEYS = ['service', 'concern', 'treatment', 'product']
const CAR_KEYS = ['car', 'vehicle', 'car_model']
const VAGUE = new Set(['something else', 'other', 'others', 'not sure', 'none', 'n/a', 'na', '-'])

/** Meta rejects line breaks in a variable; a vague answer would read badly in one. */
function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.replace(/\s+/g, ' ').trim()
  return v && v.length <= MAX_DETAIL && !v.includes('{{') && !VAGUE.has(v.toLowerCase()) ? v : null
}

/** "Braces or aligners" -> "braces or aligners"; "PPF" stays "PPF". */
function midSentence(v: string): string {
  return /^\p{Lu}\p{Ll}/u.test(v) ? v.charAt(0).toLowerCase() + v.slice(1) : v
}

/** First name, or "there" when the contact is saved under a number or handle. */
export function firstNameOf(name: string | null | undefined): string {
  const first = name?.trim().split(/\s+/)[0] ?? ''
  return /\p{L}/u.test(first) && !/[\d@_]/.test(first) ? first.slice(0, MAX_DETAIL) : 'there'
}

export function detailsFrom(name: string | null | undefined, answers: Readonly<Record<string, unknown>>): LeadDetails {
  const pick = (keys: readonly string[]) => {
    for (const k of keys) {
      const v = clean(answers[k])
      if (v) return v
    }
    return null
  }
  const service = pick(SERVICE_KEYS)
  return { name: firstNameOf(name), service: service && midSentence(service), car: pick(CAR_KEYS) }
}

/** The template follow-up for one quiet WhatsApp lead, or null when the account has none that fits. */
export async function loadFollowUpTemplate(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; contactId: string | null; kind: NudgeKind },
): Promise<FollowUpTemplate | null> {
  const { data: templates, error } = await db
    .from('message_templates')
    .select('name, language, status, body_text, header_type, header_content, buttons')
    .eq('account_id', args.accountId)
    .in('name', [...FOLLOW_UP_TEMPLATES])
  if (error) throw new Error(error.message)
  if (!templates || templates.length === 0) return null

  const [contact, qualification, inbound] = await Promise.all([
    args.contactId
      ? db.from('contacts').select('name').eq('id', args.contactId).eq('account_id', args.accountId).maybeSingle()
      : null,
    args.contactId
      ? db.from('lead_qualification').select('answers').eq('contact_id', args.contactId).eq('account_id', args.accountId).maybeSingle()
      : null,
    db.from('messages').select('id').eq('conversation_id', args.conversationId).eq('sender_type', 'customer').limit(1),
  ])
  const answers = (qualification?.data as { answers?: Record<string, unknown> } | null)?.answers ?? {}
  const lead = detailsFrom((contact?.data as { name?: string | null } | null)?.name, answers)
  return pickFollowUpTemplate(args.kind, templates as TemplateRow[], lead, (inbound.data?.length ?? 0) > 0)
}
