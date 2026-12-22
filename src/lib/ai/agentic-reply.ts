import type { SupabaseClient } from '@supabase/supabase-js'
import { bookSlot, markReadyToBook, moveDeal, saveAnswer } from '@/lib/agent/crm-actions'
import { parseDecision, type AgentDecision } from '@/lib/agent/decision'
import { EMPTY_MENU, loadAgentMenu, type AgentMenu } from '@/lib/agent/menu'
import { findOpenDealId } from '@/lib/pipeline/lead-deal'
import { outputFormat } from '@/lib/agent/prompt'
import { renderQualificationPrompt, type QualField } from '@/lib/agent/qualification'
import type { LeadQualification } from '@/lib/agent/qualification-store'
import { bookingTakenReply, renderBookingPrompt, type BookingContext } from '@/lib/appointments/context'

/**
 * WhatsApp AI replies become "agentic" only when the owner has set up lead
 * qualification questions. Until then the plain-text path is untouched. These
 * helpers add the question list and the JSON contract to the prompt, read the
 * model's answer as a validated decision, and run the allowed actions.
 */

/** The base auto-reply prompt plus what to find out and the JSON answer format. */
export function withQualification(
  basePrompt: string,
  fields: readonly QualField[],
  state: LeadQualification,
  booking: BookingContext | null = null,
  menu: AgentMenu = EMPTY_MENU,
): string {
  const rules = [
    renderQualificationPrompt(fields, state.answers, state.ready),
    ...(booking ? [renderBookingPrompt(booking, true)] : []),
    outputFormat({ tags: [], stages: menu.stages }, { fields, knownPhone: true, booking: booking !== null }),
    'Keep the "reply" text WhatsApp-friendly: short, plain, no tables. The JSON is read by software, so output nothing outside it.',
  ]
  return `${basePrompt}\n\n${rules.join('\n')}`
}

export interface AgenticOutcome {
  /** Text to send ('' when handing over). */
  text: string
  handoff: boolean
  decision: AgentDecision
}

/** Read the raw model text as a decision. `handedOff` is the marker flag from generateReply. */
export function readAgenticReply(
  raw: string,
  handedOff: boolean,
  fields: readonly QualField[],
  booking: BookingContext | null = null,
  menu: AgentMenu = EMPTY_MENU,
): AgenticOutcome {
  const decision = parseDecision(handedOff ? '[[HANDOFF]]' : raw, { tags: [], stages: menu.stages }, fields, booking ? { slots: booking.slots } : null)
  return { text: decision.handoff ? '' : decision.reply, handoff: decision.handoff, decision }
}

/**
 * Run the qualification actions of a decision. Saves what the customer said
 * even when the AI is also handing the chat over. Failures and rejected
 * actions are logged and never thrown.
 */
export async function runQualificationActions(
  db: SupabaseClient,
  args: {
    accountId: string
    contactId: string
    fields: readonly QualField[]
    decision: AgentDecision
    booking?: BookingContext | null
    channel?: string
  },
): Promise<{ replyOverride: string | null }> {
  let replyOverride: string | null = null
  for (const note of args.decision.rejected) console.warn('[ai auto-reply] action rejected:', note)
  for (const action of args.decision.actions) {
    if (action.type === 'save_answer') {
      const r = await saveAnswer(db, { accountId: args.accountId, contactId: args.contactId, fields: args.fields, field: action.field, value: action.value })
      if (!r.ok) console.warn('[ai auto-reply] save_answer failed:', r.detail)
    } else if (action.type === 'ready_to_book') {
      const r = await markReadyToBook(db, { accountId: args.accountId, contactId: args.contactId, fields: args.fields })
      if (!r.ok) console.warn('[ai auto-reply] ready_to_book failed:', r.detail)
    } else if (action.type === 'move_deal') {
      // Only stages the owner allowed ever reach here (parseDecision matched the name against the menu).
      const dealId = await findOpenDealId(db, args.accountId, args.contactId).catch(() => null)
      const r = await moveDeal(db, { accountId: args.accountId, dealId, stage: action.stage })
      if (!r.ok) console.warn('[ai auto-reply] move_deal failed:', r.detail)
    } else if (action.type === 'book_appointment' && args.booking) {
      const r = await bookSlot(db, {
        accountId: args.accountId,
        contactId: args.contactId,
        slot: action.slot,
        service: action.service,
        capacity: args.booking.settings.capacity,
        channel: args.channel ?? 'whatsapp',
        timezone: args.booking.settings.timezone,
      })
      if (!r.ok) {
        console.warn('[ai auto-reply] booking failed:', r.detail)
        // The reply was written assuming the booking worked; never send that.
        replyOverride = bookingTakenReply(args.booking)
      }
    }
  }
  return { replyOverride }
}

/** The stages the WhatsApp and Messenger AI may move a deal into (ai_configs.allow_stage_ids), as a menu. */
export async function loadAllowedStages(db: SupabaseClient, accountId: string): Promise<AgentMenu> {
  const { data } = await db.from('ai_configs').select('allow_stage_ids').eq('account_id', accountId).maybeSingle()
  const ids = (data as { allow_stage_ids?: string[] | null } | null)?.allow_stage_ids ?? []
  if (ids.length === 0) return EMPTY_MENU
  const menu = await loadAgentMenu(db, accountId, [], ids)
  return { tags: [], stages: menu.stages }
}
