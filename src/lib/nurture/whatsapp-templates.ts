// ============================================================
// Picks the WhatsApp template for an automatic follow-up.
//
// Outside the 24h customer-service window Meta only accepts an approved
// template, and every business has its own set (each Autopilot pack writes
// different ones). So the choice is made from the account's OWN approved
// templates, and only when every variable can be filled with something the
// customer really told us. If nothing fits, no follow-up is sent.
//
// Left out on purpose: templates that say the person has already been a
// customer (maintenance_reminder, checkup_recall, treatment_check_in). A
// lead who only asked a question was never "detailed" or "last visited".
// ============================================================

import type { NudgeKind } from './engine'

type Detail = 'name' | 'service' | 'car'

/** What {{1}}, {{2}}, ... mean, per template name. A business may have approved
 *  a shorter wording, so only the first N are used, N being its own count. */
const DETAILS: Readonly<Record<string, readonly Detail[]>> = {
  quote_follow_up: ['name', 'service', 'car'],
  consultation_follow_up: ['name', 'service'],
  enquiry_follow_up: ['name', 'service'],
  lead_follow_up: ['name', 'service'],
  current_offer: ['name'],
}

const ASKED_ABOUT = ['quote_follow_up', 'consultation_follow_up', 'enquiry_follow_up'] as const

/** Best first. Later names are fallbacks when an earlier one is missing or can't be filled. */
const PREFERENCE: Readonly<Record<NudgeKind, readonly string[]>> = {
  soft_check_in: [...ASKED_ABOUT, 'lead_follow_up', 'current_offer'],
  value_content: ['lead_follow_up', ...ASKED_ABOUT, 'current_offer'],
  offer: ['current_offer', ...ASKED_ABOUT, 'lead_follow_up'],
  final_call: ['lead_follow_up', 'current_offer', ...ASKED_ABOUT],
}

/** For a lead who never replied: they asked about nothing, so it only checks in. */
const NEVER_REPLIED = ['lead_follow_up'] as const

export const FOLLOW_UP_TEMPLATES: readonly string[] = Object.keys(DETAILS)

export interface TemplateRow {
  name: string
  language: string | null
  status: string | null
  body_text: string | null
  header_type: string | null
  header_content: string | null
  buttons: unknown
}

export interface LeadDetails {
  name: string
  service: string | null
  car: string | null
}

export interface FollowUpTemplate {
  templateName: string
  language: string
  params: string[]
  /** The message as the customer will read it, for the follow-up log. */
  text: string
}

/** Number of positional variables, or null when they aren't exactly {{1}}..{{n}}. */
function variableCount(body: string): number | null {
  const seen = new Set([...body.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]))
  for (let i = 1; i <= seen.size; i++) if (!seen.has(String(i))) return null
  return seen.size
}

/** A header or button that needs its own value can't be filled here. */
function needsMore(t: TemplateRow): boolean {
  const type = t.header_type?.toLowerCase()
  if (type && type !== 'text') return true
  return `${t.header_content ?? ''}${t.buttons ? JSON.stringify(t.buttons) : ''}`.includes('{{')
}

export function pickFollowUpTemplate(
  kind: NudgeKind,
  templates: readonly TemplateRow[],
  lead: LeadDetails,
  hasReplied: boolean,
): FollowUpTemplate | null {
  for (const name of hasReplied ? PREFERENCE[kind] : NEVER_REPLIED) {
    for (const t of templates) {
      if (t.name !== name || t.status?.toUpperCase() !== 'APPROVED' || !t.body_text || needsMore(t)) continue
      const count = variableCount(t.body_text)
      if (count === null || count > DETAILS[name].length) continue
      const values = DETAILS[name].slice(0, count).map((d) => lead[d])
      if (values.some((v) => !v)) continue
      const params = values as string[]
      return {
        templateName: name,
        language: t.language || 'en',
        params,
        text: t.body_text.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => params[Number(n) - 1]),
      }
    }
  }
  return null
}
