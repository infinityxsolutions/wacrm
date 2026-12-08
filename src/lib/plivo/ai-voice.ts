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
import type { ChatMessage } from '@/lib/ai/types'

export interface VoiceTurnResult {
  /** What to <Speak> next. */
  speakText: string
  /** True when the call should end after speaking (handoff, goodbye, or no AI configured). */
  shouldHangup: boolean
}

// Includes a recording notice: this call is recorded (see
// startCallRecording in src/lib/plivo/client.ts), and Indian telecom/
// privacy practice expects the caller be told that up front rather
// than silently.
const GREETING =
  "Hi, thanks for calling! This call may be recorded for quality. I'm the AI assistant here, how can I help you today?"
const NO_AI_MESSAGE =
  "Sorry, our AI assistant isn't set up yet. Please leave a message after the tone, or try WhatsApp instead."
const HANDOFF_MESSAGE =
  "Let me get a member of our team to help with that — they'll call you back shortly. Thanks for calling!"

/**
 * First turn of an inbound call: no customer utterance yet, just greet.
 * Returns null if the account has no usable AI config (caller falls
 * back to buildUnavailableXml / buildDialHumanXml).
 */
export async function greetingForCall(
  db: SupabaseClient,
  accountId: string,
): Promise<VoiceTurnResult | null> {
  const config = await loadAiConfig(db, accountId)
  if (!config) return null
  return { speakText: GREETING, shouldHangup: false }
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
    buildSystemPrompt({ userPrompt: config.systemPrompt, mode: 'auto_reply', knowledge }) +
    '\n\nThis conversation is a live PHONE CALL, not a WhatsApp chat: the customer is speaking out loud and your reply will be read aloud by text-to-speech. Keep replies short (1-3 sentences), conversational, and avoid anything that only makes sense written down (links, bullet points, emoji).'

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
  }

  if (handoff || !text) {
    return { speakText: HANDOFF_MESSAGE, shouldHangup: true }
  }

  return { speakText: text, shouldHangup: text.split(HANDOFF_SENTINEL).join('').trim() === '' }
}
