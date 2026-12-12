// ============================================================
// Maps each nurture nudge kind to the Meta-approved WhatsApp template that
// carries it, since a WhatsApp send outside the 24h customer-service window
// MUST use a pre-approved template - free text is rejected by Meta.
//
// These three Marketing templates already exist in WhatsApp Manager for the
// Gloss-Garage WABA (business_id 520095445055669), created Dec 3, 2026,
// status "Active - Quality pending" (not yet rated - no sends against them
// yet), single body variable {{1}} = contact's first name:
//
//   quote_follow_up      "Hi {{1}}, thanks for asking about <service> for
//                         your <car>. Would you like us to reserve a slot
//                         this week? Reply here and we'll set it up."
//   maintenance_reminder "Hi {{1}}, it's been a while since your <car> was
//                         detailed at Gloss Garage. Regular care keeps it
//                         looking new. Reply here to book your next visit."
//   current_offer        "Hi {{1}}, special offer at Gloss Garage: Premium
//                         PPF packages starting at Rs 49,999 (limited-time
//                         campaign). Reply here to book your slot."
//
// quote_follow_up and maintenance_reminder also carry service/car-model
// variables ({{2}}, {{3}}) in their live Meta versions - callers must fill
// those from the lead's own conversation context (what they asked about),
// not with placeholder text, or the send will read as generic spam.
//
// final_call has NO template yet. Rather than invent an untested one here,
// this falls back to current_offer - the same content Meta already
// approved, used one extra time as the last attempt before the engine caps
// out. Swap in a dedicated "last_chance" template once one exists and is
// approved (ask Shyam before submitting new templates to Meta - a rejected
// submission can affect the account's messaging quality rating).
// ============================================================

import type { NudgeKind } from './engine'

export interface WhatsappNudgeTemplate {
  templateName: string
  language: string
}

const NUDGE_TEMPLATES: Record<NudgeKind, WhatsappNudgeTemplate> = {
  soft_check_in: { templateName: 'quote_follow_up', language: 'en' },
  value_content: { templateName: 'maintenance_reminder', language: 'en' },
  offer: { templateName: 'current_offer', language: 'en' },
  final_call: { templateName: 'current_offer', language: 'en' },
}

export function whatsappTemplateForNudge(kind: NudgeKind): WhatsappNudgeTemplate {
  return NUDGE_TEMPLATES[kind]
}

/**
 * The follow-up for a lead who never replied to the first message: there is nothing they
 * asked about, so it only checks in. Created by the Autopilot pack; a single body variable,
 * {{1}} = the contact's first name.
 */
export const NO_REPLY_FOLLOW_UP = 'lead_follow_up'
