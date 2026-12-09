/**
 * "Reading Silent Intent" ask, call side: when a voice call ends, scan
 * its transcript for a stated callback request ("call me back
 * tomorrow at 5", "ping me after 3pm Friday") and, if one is found,
 * auto-create the reminder task — so the AI's existing voice
 * instructions (buildSystemPrompt / Knowledge base) don't have to
 * manually trigger it mid-call, and the detailer doesn't have to
 * re-listen to the recording to catch the date/time themselves.
 *
 * Deliberately a SEPARATE, best-effort AI call after the conversation
 * (not parsed inline during the live turn loop in ai-voice.ts): a
 * missed extraction here costs nothing but a missing reminder, so it
 * must never throw into — or add latency to — the live call flow.
 *
 * Reuses the same per-account AI config as WhatsApp replies and the
 * voice turns themselves (one provider/key per account, see
 * src/lib/ai/config.ts) rather than a separate "callback parser"
 * provider.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import type { ChatMessage } from '@/lib/ai/types'

const EXTRACT_SYSTEM_PROMPT = `You read a transcript of a phone call between a customer and a business's AI voice assistant.
Decide whether the customer asked to be called back at a specific day/time (not just "sometime", not a vague "later").
Reply with ONLY a single-line JSON object, no prose, no markdown fences:
{"callback_requested": true|false, "when_iso": "<ISO 8601 datetime in the next 30 days, or null>", "note": "<short plain-language reason, or null>"}
Rules:
- "when_iso" must be null unless the customer named or clearly implied a specific day AND time (e.g. "tomorrow at 5pm", "Friday morning", "day after tomorrow evening" -> pick a reasonable specific hour).
- If only a day is given with no time, default to 11:00 local time that day.
- Never invent a date the transcript doesn't support. If in doubt, set callback_requested to false.
- Today's date is provided at the end of the transcript as the last line — use it to resolve relative dates like "tomorrow".`

export interface CallbackExtraction {
  callbackRequested: boolean
  whenIso: string | null
  note: string | null
}

function parseExtraction(raw: string): CallbackExtraction | null {
  // Model is asked for a bare JSON line but may still wrap it in a
  // sentence or fence — pull out the first {...} blob defensively.
  const match = raw.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const obj = JSON.parse(match[0])
    if (typeof obj.callback_requested !== 'boolean') return null
    const whenIso = typeof obj.when_iso === 'string' ? obj.when_iso : null
    const parsed = whenIso ? new Date(whenIso) : null
    const valid = parsed && !Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now()
    return {
      callbackRequested: obj.callback_requested === true && valid === true,
      whenIso: valid ? parsed!.toISOString() : null,
      note: typeof obj.note === 'string' ? obj.note.slice(0, 500) : null,
    }
  } catch {
    return null
  }
}

/**
 * Looks at a finished call's transcript and, if the account has an AI
 * configured, asks it whether the customer requested a specific
 * callback time. Returns null on any failure (no config, no transcript,
 * provider error, unparsable reply) — callers should treat null as
 * "nothing to do", never as an error to surface.
 */
export async function extractCallbackRequest(
  db: SupabaseClient,
  accountId: string,
  transcript: ChatMessage[],
): Promise<CallbackExtraction | null> {
  if (!transcript.length) return null
  try {
    const config = await loadAiConfig(db, accountId, { requireActive: false })
    if (!config) return null

    const transcriptText = transcript.map((t) => `${t.role}: ${t.content}`).join('\n')
    const today = new Date().toISOString().slice(0, 10)

    const result = await generateReply({
      config,
      systemPrompt: EXTRACT_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: `${transcriptText}\n\n(Today's date: ${today})` }],
    })

    return parseExtraction(result.text)
  } catch {
    return null
  }
}
