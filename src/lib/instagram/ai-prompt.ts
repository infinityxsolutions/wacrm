import { buildSystemPrompt } from '@/lib/ai/defaults'
import type { ChatMessage } from '@/lib/ai/types'
import type { AgentMenu } from '@/lib/agent/menu'
import { outputFormat } from '@/lib/agent/prompt'
import { renderQualificationPrompt, type Answers, type QualField } from '@/lib/agent/qualification'
import { renderBookingPrompt, type BookingContext } from '@/lib/appointments/context'

export { OUTPUT_FORMAT, outputFormat } from '@/lib/agent/prompt'

/** The shape of a stored Instagram message the AI needs. */
export interface StoredMessage {
  direction: 'in' | 'out'
  content: string
}

const PUBLIC_REPLY_PREFIX = '↩ Public reply:'
const MAX_CONTENT = 1000

/**
 * Turn a conversation's stored messages (oldest first) into the user/assistant
 * turns the AI providers expect. Notes about public comment replies are left
 * out, consecutive turns by the same side are merged, and the thread must
 * start with the customer.
 */
export function toChatMessages(stored: StoredMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of stored) {
    const content = m.content.trim().slice(0, MAX_CONTENT)
    if (!content || content.startsWith(PUBLIC_REPLY_PREFIX)) continue
    const role = m.direction === 'in' ? 'user' : 'assistant'
    const last = out[out.length - 1]
    if (last && last.role === role) last.content += `\n${content}`
    else out.push({ role, content })
  }
  while (out[0] && out[0].role !== 'user') out.shift()
  return out
}

/**
 * System prompt for an AI reply on Instagram: the business's own AI setup
 * (persona, tone, knowledge base, hand-over rules) plus rules specific to
 * Instagram DMs and to turning the chat into a lead.
 */
export function buildInstagramPrompt(args: {
  userPrompt: string | null
  knowledge: string[]
  askPhone: boolean
  /** What the owner wants the AI to achieve (e.g. "book a detailing appointment"). */
  goal?: string
  /** Extra rules the AI must follow, in the owner's words. */
  guardrails?: string
  /** Tags and stages the owner allowed the AI to use. */
  menu?: AgentMenu
  /** The owner's price list as text (list prices only, never the minimum). */
  priceList?: string
  /** The ad or reel this customer was looking at (see shared-context). */
  shared?: string
  /** Qualification questions, and what is already known about this lead. */
  qualification?: { fields: readonly QualField[]; answers: Answers; ready: boolean }
  /** Free appointment times, when booking is switched on; `hasContact` is whether a phone number was captured. */
  booking?: { context: BookingContext; hasContact: boolean }
}): string {
  const base = buildSystemPrompt({ userPrompt: args.userPrompt, mode: 'auto_reply', knowledge: args.knowledge })
  const rules = [
    'This conversation is on Instagram direct messages, not WhatsApp. Use plain text only: no markdown, no asterisks, no lists. Keep replies to at most three short sentences and at most one emoji.',
  ]
  if (args.goal?.trim()) rules.push(`The business owner's goal for these chats: ${args.goal.trim()}. Work toward it in every reply.`)
  if (args.guardrails?.trim()) rules.push(`Rules from the business owner that you must always follow:\n${args.guardrails.trim()}`)
  if (args.priceList?.trim()) rules.push(args.priceList.trim())
  if (args.shared?.trim()) rules.push(args.shared.trim())
  if (args.qualification) rules.push(renderQualificationPrompt(args.qualification.fields, args.qualification.answers, args.qualification.ready))
  if (args.booking) rules.push(renderBookingPrompt(args.booking.context, args.booking.hasContact))
  if (args.askPhone) {
    rules.push(
      'Your aim is to help the customer and turn the chat into a booking. After you have answered their first question, invite them once to share their WhatsApp phone number so the team can follow up. Do not ask again if they ignore it. Never ask for payment details, passwords or one-time codes.',
    )
  }
  rules.push(outputFormat(args.menu, { fields: args.qualification?.fields, booking: args.booking !== undefined }))
  return `${base}\n\n${rules.join('\n')}`
}

/** A short, honest note for the team when the AI steps aside. */
export function handoffSummary(lastCustomerMessage: string | null): string {
  const last = lastCustomerMessage?.trim().slice(0, 200)
  return last ? `The AI handed this chat to a person. The customer's last message: "${last}"` : 'The AI handed this chat to a person.'
}
