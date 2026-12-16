import type { SupabaseClient } from '@supabase/supabase-js'
import { loadAiConfig } from '@/lib/ai/config'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { generateReply } from '@/lib/ai/generate'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import type { ChatMessage } from '@/lib/ai/types'
import { logAiUsage } from '@/lib/ai/usage'
import { loadAgentMenu } from '@/lib/agent/menu'
import { loadPrices } from '@/lib/pricing/store'
import { loadCallbackSettings } from './settings'
import { businessLabel, LINES, openingLine } from './script'
import { computeTurn, parseCallState, type CallState } from './voice-agent'

// ============================================================
// The database side of a call-back call: loads what the AI may use (the owner's
// business context, knowledge base and price list), runs one validated turn, and
// saves the state on the call so the next turn and the post-call step can use it.
// A "don't call me again" is written to the contact the moment it is said.
// ============================================================

export interface CallbackCallRow {
  id: string
  account_id: string
  contact_id: string | null
  callback_attempt_id: string
  ai_state: unknown
}

interface AttemptInfo {
  service: string
}

async function loadAttempt(db: SupabaseClient, attemptId: string): Promise<AttemptInfo> {
  const { data } = await db.from('callback_attempts').select('service').eq('id', attemptId).maybeSingle()
  return { service: (data as { service?: string } | null)?.service ?? '' }
}

async function loadBusiness(db: SupabaseClient, accountId: string): Promise<string> {
  const settings = await loadCallbackSettings(db, accountId)
  const { data } = await db.from('accounts').select('name').eq('id', accountId).maybeSingle()
  return businessLabel(settings, (data as { name?: string } | null)?.name)
}

async function saveState(db: SupabaseClient, callId: string, previous: unknown, state: CallState, log: string[]): Promise<void> {
  const before = typeof previous === 'object' && previous !== null && Array.isArray((previous as { log?: unknown }).log)
    ? ((previous as { log: unknown[] }).log.filter((l): l is string => typeof l === 'string'))
    : []
  await db.from('calls').update({ ai_state: { ...state, log: [...before, ...log].slice(-40) } }).eq('id', callId)
}

/** The first thing said on the call: who, that it is an AI, why, the benefit, the recording notice. */
export async function callbackOpening(db: SupabaseClient, call: CallbackCallRow): Promise<string> {
  const { data: contact } = call.contact_id ? await db.from('contacts').select('name').eq('id', call.contact_id).maybeSingle() : { data: null }
  const attempt = await loadAttempt(db, call.callback_attempt_id)
  const business = await loadBusiness(db, call.account_id)
  return openingLine({ name: (contact as { name?: string | null } | null)?.name ?? null, business, service: attempt.service })
}

export interface CallbackTurnResult {
  speak: string
  hangup: boolean
}

export async function handleCallbackTurn(args: {
  db: SupabaseClient
  call: CallbackCallRow
  transcript: ChatMessage[]
  callerSpeech: string
}): Promise<CallbackTurnResult> {
  const { db, call } = args
  const state = parseCallState(call.ai_state)

  const config = await loadAiConfig(db, call.account_id)
  if (!config) {
    await saveState(db, call.id, call.ai_state, state, ['The AI agent is not set up, so the call was ended'])
    return { speak: LINES.noAi, hangup: true }
  }
  const settings = await loadCallbackSettings(db, call.account_id)
  const [prices, attempt, business, knowledge, menu] = await Promise.all([
    loadPrices(db, call.account_id),
    loadAttempt(db, call.callback_attempt_id),
    loadBusiness(db, call.account_id),
    retrieveKnowledge(db, call.account_id, config, args.callerSpeech),
    loadAgentMenu(db, call.account_id, settings.allowTagIds, settings.allowStageIds),
  ])
  const baseSystem = buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'draft', knowledge })

  const outcome = await computeTurn({
    generate: async (system, messages) => {
      const { text, usage } = await generateReply({ config, systemPrompt: system, messages })
      void logAiUsage(db, {
        accountId: call.account_id,
        conversationId: call.id,
        mode: 'auto_reply',
        provider: config.provider,
        model: config.model,
        usage,
        keySource: config.keySource,
      })
      return text
    },
    baseSystem,
    business,
    service: attempt.service,
    listing: prices.listing,
    bands: prices.bands,
    menu,
    state,
    transcript: args.transcript,
    callerSpeech: args.callerSpeech,
  })

  await saveState(db, call.id, call.ai_state, outcome.state, outcome.log)
  if (outcome.state.optedOut && call.contact_id) {
    await db.from('contacts').update({ call_opt_out: true, call_opt_out_at: new Date().toISOString() }).eq('id', call.contact_id)
  }
  return { speak: outcome.speak, hangup: outcome.hangup }
}
