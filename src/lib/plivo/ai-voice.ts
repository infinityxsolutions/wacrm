/**
 * AI voice-call turn handler.
 *
 * Reuses the exact same provider-agnostic AI layer the WhatsApp auto-
 * reply bot uses (src/lib/ai/generate.ts, config, knowledge base) —
 * there is deliberately no separate "voice AI" provider/key/knowledge
 * base to configure. A business's AI Agent setup (Settings → Agent
 * setup) answers both WhatsApp texts and now phone calls with the same
 * brain. Only the I/O differs: Plivo's built-in speech recognition
 * (<GetInput inputType="speech">) stands in for the WhatsApp message,
 * and the reply is <Speak> instead of a text send.
 *
 * Call flow (see src/app/api/plivo/webhook/route.ts):
 *   1. Inbound call rings in -> answer_url hit -> greet + first <GetInput>
 *   2. Each recognized utterance POSTs back to this same webhook with
 *      the transcript -> handleVoiceTurn() -> next <Speak>+<GetInput>
 *   3. Model hands off (same HANDOFF_SENTINEL as WhatsApp) -> polite
 *      goodbye + hangup; a missed/unanswered-by-AI call still gets a
 *      follow-up task via the existing handle_missed_call trigger (075)
 *      since that trigger fires on any `calls` row regardless of
 *      provider.
 *
 * Deliberately NOT implemented here: real-time (sub-second, barge-in)
 * voice AI over a media-stream websocket. Plivo's turn-based
 * <GetInput>/<Speak> loop has a visible ~1-2s round trip per turn,
 * which is fine for a first version and needs zero new infrastructure;
 * upgrading to streaming audio is a separate, larger piece of work
 * (see AGENTS.md roadmap note on this file).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadAiConfig } from '@/lib/ai/config'
import { buildSystemPrompt, HANDOFF_SENTINEL } from '@/lib/ai/defaults'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import type { AiConfig, ChatMessage } from '@/lib/ai/types'

export interface VoiceTurnResult {
  /** What to <Speak> next. */
  speakText: string
  /** True when the call should end after speaking (handoff, goodbye, or no AI configured). */
  shouldHangup: boolean
}

// Fixed, verbatim safety line — spoken immediately on pickup, before any
// AI generation, so there's no dead air and the recording disclosure is
// never at the mercy of a model skipping it. Indian telecom/privacy
// practice expects this said up front rather than silently.
const DISCLOSURE = 'Hi, thanks for calling! This call may be recorded for quality.'
const DEFAULT_OPENING_FALLBACK = "I'm the assistant here — how can I help you today?"
const NO_AI_MESSAGE =
  "Sorry, our AI assistant isn't set up yet. Please leave a message after the tone, or try WhatsApp instead."
const HANDOFF_MESSAGE =
  "Let me get a member of our team to help with that — they'll call you back shortly. Thanks for calling!"

/**
 * Appended to every voice-call system prompt (opening line and every
 * turn after it). Rewrites the WhatsApp-reactive scaffold's instincts
 * for a live phone call: the whole point of a sales/support call is
 * the assistant driving it forward with qualifying questions toward a
 * booked slot or a clear next step, not waiting to be asked things —
 * and a thin knowledge base must not silently end the call (that only
 * makes sense for a WhatsApp handoff, not for someone still on the
 * line). The actual qualifying questions, trust-building steps and
 * objection handling come from each account's own Business context and
 * Knowledge Base (e.g. its own Call Script documents) — nothing
 * business-specific is hardcoded here, since this one codebase serves
 * every account.
 */
const CALL_MODE_SUFFIX =
  '\n\nThis conversation is a live PHONE CALL, not a WhatsApp chat: the customer is speaking out loud and your reply will be read aloud by text-to-speech. ' +
  'Keep replies short (1-3 sentences), conversational, and avoid anything that only makes sense written down (links, bullet points, emoji, headings). ' +
  'Drive the call forward like a trained salesperson running a phone script, not a passive FAQ bot: after acknowledging what the caller said, always move the conversation forward with one relevant qualifying question (for example — what they need, which option/package interests them, their city/location, timing) until you have enough to invite them to book a slot or confirm next steps. ' +
  'Follow any call-opening, qualifying-question, or objection-handling script found in the business context or knowledge base above if one exists — treat it as the playbook for how this call should go, not just background reading. ' +
  'Do not go quiet or end the call just because one specific detail is not in the knowledge base — acknowledge briefly that you will confirm it with the team, then keep the conversation moving with your next question. ' +
  'Only end the call (hand off) when the caller explicitly asks for a human, is upset or complaining, or has clearly finished the conversation.'

/**
 * First turn of a call: no customer utterance yet. Speaks the fixed
 * disclosure immediately, then asks the AI to generate the actual
 * opening (greeting + first qualifying question) from the account's
 * own business context / knowledge base / call scripts, so the opening
 * is never a generic "how can I help" dead end. Falls back to a plain
 * generic line if generation fails for any reason — a call must never
 * break because the opening-line model call errored.
 *
 * Returns null if the account has no usable AI config (caller falls
 * back to buildUnavailableXml / buildDialHumanXml).
 */
export async function greetingForCall(
  db: SupabaseClient,
  accountId: string,
  direction: 'inbound' | 'outbound',
): Promise<VoiceTurnResult | null> {
  const config = await loadAiConfig(db, accountId)
  if (!config) return null

  const opening = await generateOpeningLine(db, accountId, config, direction)
  return { speakText: `${DISCLOSURE} ${opening}`, shouldHangup: false }
}

async function generateOpeningLine(
  db: SupabaseClient,
  accountId: string,
  config: AiConfig,
  direction: 'inbound' | 'outbound',
): Promise<string> {
  try {
    const knowledge = await retrieveKnowledge(
      db,
      accountId,
      config,
      direction === 'outbound'
        ? 'outbound call script opening greeting qualifying questions'
        : 'inbound call script opening greeting qualifying questions',
    )
    const systemPrompt =
      buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'draft', knowledge }) +
      CALL_MODE_SUFFIX +
      (direction === 'outbound'
        ? '\n\nThis call is OUTBOUND: the business is calling a lead/contact who reached out or was left a message earlier. This is the very first thing you say after the recording disclosure (already spoken) — briefly say who is calling and why, then ask your first qualifying question. One or two sentences only.'
        : '\n\nThis call is INBOUND: a caller just rang the business number. This is the very first thing you say after the recording disclosure (already spoken) — welcome them briefly and ask your first qualifying question to understand what they need. One or two sentences only.')

    const { text } = await generateReply({
      config,
      systemPrompt,
      messages: [{ role: 'user', content: '(The call has just connected. Open the call now.)' }],
    })
    return text.trim() || DEFAULT_OPENING_FALLBACK
  } catch {
    // Never let an opening-line generation failure break call pickup.
    return DEFAULT_OPENING_FALLBACK
  }
}

/**
 * One AI voice turn: take the caller's recognized speech, run it
 * through the same system prompt + knowledge base + model the WhatsApp
 * bot uses, and return what to say back. `transcript` so far (oldest
 * first) lets a multi-turn call keep context, same shape as the
 * WhatsApp conversation history.
 */
export async function handleVoiceTurn(args: {
  db: SupabaseClient
  accountId: string
  callId: string
  contactId: string | null
  /** Conversation so far: caller turns are role 'user', AI turns 'assistant'. */
  transcript: ChatMessage[]
  /** The caller's latest recognized utterance. */
  callerSpeech: string
}): Promise<VoiceTurnResult> {
  const { db, accountId, callId, contactId, transcript, callerSpeech } = args

  const config = await loadAiConfig(db, accountId)
  if (!config) {
    return { speakText: NO_AI_MESSAGE, shouldHangup: true }
  }

  const messages: ChatMessage[] = [...transcript, { role: 'user', content: callerSpeech }]

  const knowledge = await retrieveKnowledge(db, accountId, config, callerSpeech)
  const systemPrompt =
    buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'auto_reply', knowledge }) + CALL_MODE_SUFFIX

  const { text, handoff, knowledgeGap, usage } = await generateReply({
    config,
    systemPrompt,
    messages,
  })

  void logAiUsage(db, {
    accountId,
    conversationId: callId,
    mode: 'auto_reply',
    provider: config.provider,
    model: config.model,
    usage,
    keySource: config.keySource,
  })

  if (knowledgeGap) {
    const { data: account } = await db
      .from('accounts')
      .select('owner_user_id')
      .eq('id', accountId)
      .single()

    await db.from('ai_knowledge_questions').insert({
      account_id: accountId,
      channel: 'voice_call',
      conversation_id: null,
      contact_id: contactId,
      question: callerSpeech,
    })

    if (account?.owner_user_id) {
      await db.from('notifications').insert({
        account_id: accountId,
        user_id: account.owner_user_id,
        type: 'ai_knowledge_gap',
        conversation_id: null,
        contact_id: contactId,
        title: 'The AI assistant hit a knowledge gap on a call',
        body: callerSpeech,
      })
    }

    // Unlike the WhatsApp auto-reply path, a knowledge gap must NOT end
    // a live call — the caller is still on the line. Ask again with the
    // 'draft' prompt (no handoff-sentinel instruction, so the model
    // writes a natural "I'll check and confirm" line instead of a bare
    // sentinel) and keep the call moving per CALL_MODE_SUFFIX. A true
    // handoff (explicit human request / complaint) is handled below,
    // unaffected by this branch.
    try {
      const { text: continued } = await generateReply({
        config,
        systemPrompt:
          buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'draft', knowledge }) + CALL_MODE_SUFFIX,
        messages,
      })
      if (continued.trim()) {
        return { speakText: continued.trim(), shouldHangup: false }
      }
    } catch {
      // Fall through to the generic handoff message below rather than
      // breaking the call on a second provider failure.
    }
  }

  if (handoff || !text) {
    return { speakText: HANDOFF_MESSAGE, shouldHangup: true }
  }

  return { speakText: text, shouldHangup: text.split(HANDOFF_SENTINEL).join('').trim() === '' }
}
