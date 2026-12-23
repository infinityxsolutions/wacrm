// ============================================================
// Turns a nurture decision (which nudge kind) into actual message text,
// using the SAME AI config, knowledge base and goal/guardrails context the
// business already set up for live replies - not a separate "nurture
// persona". Channel-agnostic: works for both WhatsApp and Instagram since
// both already share src/lib/ai/* under the hood.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import type { NudgeKind, Channel } from './engine'

const NUDGE_INTENT: Record<NudgeKind, string> = {
  soft_check_in:
    'Write a short, low-pressure check-in. The customer went quiet after asking about something or showing interest - do not pressure them, just reopen the door and invite them to reply.',
  value_content:
    'Write a short, genuinely useful message: a tip, a likely objection answered, or a reason to care again (e.g. a maintenance reminder). Do not push a sale directly.',
  offer:
    'Write a short, concrete nudge toward closing: a specific offer, current price, or availability, within the limits the business owner set (never invent a discount or guarantee they did not authorize).',
  final_call:
    'Write the last follow-up before you stop contacting them. Be warm, brief, and make it easy to say yes or no - do not sound desperate or repeat earlier messages.',
}

export interface NurtureGenerateDeps {
  db: SupabaseClient
  loadRecentMessages: (accountId: string, conversationId: string, channel: Channel) => Promise<{ role: 'user' | 'assistant'; content: string }[]>
  loadGoalAndGuardrails: (accountId: string, channel: Channel) => Promise<{ goal: string; guardrails: string; userPrompt: string | null }>
}

const MAX_NUDGE_CHARS = 500

/**
 * A quiet conversation almost always ends with OUR message, and some models
 * reject a request whose last turn is the assistant's (HTTP 400). Close it
 * with a neutral note in the customer's slot; the system prompt says what it is.
 */
const QUIET_NOTE = '[CRM note: the customer has not replied. Write the follow-up message now.]'

export function endWithUserTurn<T extends { role: 'user' | 'assistant'; content: string }>(
  history: readonly T[],
): { role: 'user' | 'assistant'; content: string }[] {
  if (history[history.length - 1]?.role === 'user') return [...history]
  return [...history, { role: 'user', content: QUIET_NOTE }]
}

export async function generateNudgeMessage(
  deps: NurtureGenerateDeps,
  args: { accountId: string; conversationId: string; channel: Channel; kind: NudgeKind },
  ): Promise<string | null> {
  const config = await loadAiConfig(deps.db, args.accountId)
  if (!config) return null

const [{ goal, guardrails, userPrompt }, history] = await Promise.all([
  deps.loadGoalAndGuardrails(args.accountId, args.channel),
  deps.loadRecentMessages(args.accountId, args.conversationId, args.channel),
  ])

const lastCustomerMessage = [...history].reverse().find((m) => m.role === 'user')?.content ?? ''
  const knowledge = lastCustomerMessage ? await retrieveKnowledge(deps.db, args.accountId, config, lastCustomerMessage) : []

    const base = buildSystemPrompt({ userPrompt, mode: 'auto_reply', knowledge })
  const systemPrompt = [
    base,
    `You are re-engaging a ${args.channel === 'whatsapp' ? 'WhatsApp' : 'Instagram'} contact who has gone quiet. ${NUDGE_INTENT[args.kind]}`,
    'A final message starting with "[CRM note:" comes from this system, not from the customer. Never mention or quote it.',
    'Plain text only, no markdown. At most two short sentences. Never claim a discount, warranty, or promise that is not in your knowledge base or in what the business owner told you below.',
    goal.trim() ? `Business goal: ${goal.trim()}` : '',
    guardrails.trim() ? `Rules you must follow: ${guardrails.trim()}` : '',
    ]
  .filter(Boolean)
  .join('\n\n')

try {
  const result = await generateReply({ config, systemPrompt, messages: endWithUserTurn(history) })
  if (result.handoff || !result.text.trim()) return null
  return result.text.trim().slice(0, MAX_NUDGE_CHARS)
} catch (err) {
  console.error('[nurture generate] AI call failed:', err instanceof Error ? err.message : err)
  return null
}
}
