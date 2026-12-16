/**
 * Helpers shared by both Plivo call webhooks — the PSTN one
 * (src/app/api/plivo/webhook/route.ts) and the WhatsApp-calling one
 * (src/app/api/plivo/whatsapp-webhook/route.ts). Split out so adding
 * the WhatsApp route didn't mean copy-pasting the transcript/callback-
 * task logic (and risking the two copies drifting).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { extractCallbackRequest } from '@/lib/plivo/extract-callback'
import type { ChatMessage } from '@/lib/ai/types'

export function xmlResponse(xml: string) {
  // Plivo's XML parser takes its charset from the HTTP header, not just
  // the <?xml?> prolog; without an explicit charset here it has rejected
  // UTF-8 bodies containing multi-byte punctuation (em dash, curly quotes
  // from AI-generated text) as "Invalid Answer XML" and hung up on the
  // caller with a busy tone.
  return new Response(xml, { headers: { 'Content-Type': 'text/xml; charset=UTF-8' } })
}

export async function formFields(req: Request): Promise<Record<string, string>> {
  // Plivo posts application/x-www-form-urlencoded for every callback
  // (answer_url, GetInput action, hangup_url) — never JSON.
  const form = await req.formData()
  const out: Record<string, string> = {}
  for (const [k, v] of form.entries()) out[k] = String(v)
  return out
}

/** Appends one turn to calls.ai_transcript (JSONB array), capped so a long call can't grow it unbounded. */
export async function appendTranscript(
  db: SupabaseClient,
  callId: string,
  turn: ChatMessage,
): Promise<ChatMessage[]> {
  const { data } = await db.from('calls').select('ai_transcript').eq('id', callId).maybeSingle()
  const transcript: ChatMessage[] = Array.isArray(data?.ai_transcript) ? data.ai_transcript : []
  const next = [...transcript, turn].slice(-20)
  await db.from('calls').update({ ai_transcript: next }).eq('id', callId)
  return next
}

/**
 * After a completed call, checks the transcript for a stated callback
 * time (see src/lib/plivo/extract-callback.ts) and, if found, creates
 * the reminder task automatically. Best-effort: any failure here is
 * swallowed, never thrown, so it can't turn a successful call into a
 * broken webhook response.
 */
export async function createCallbackTaskIfRequested(db: SupabaseClient, callId: string) {
  try {
    const { data: call } = await db
      .from('calls')
      .select('account_id, contact_id, conversation_id, ai_transcript')
      .eq('id', callId)
      .maybeSingle()
    if (!call || !Array.isArray(call.ai_transcript) || call.ai_transcript.length === 0) return

    const extraction = await extractCallbackRequest(db, call.account_id, call.ai_transcript as ChatMessage[])
    if (!extraction?.callbackRequested || !extraction.whenIso) return

    let contactName: string | null = null
    let assignedAgent: string | null = null
    if (call.contact_id) {
      const { data: contact } = await db.from('contacts').select('name').eq('id', call.contact_id).maybeSingle()
      contactName = contact?.name ?? null
    }
    if (call.conversation_id) {
      const { data: conversation } = await db
        .from('conversations')
        .select('assigned_agent_id')
        .eq('id', call.conversation_id)
        .maybeSingle()
      assignedAgent = conversation?.assigned_agent_id ?? null
    }

    // Idempotent via the same uq_tasks_source_call unique index the
    // missed-call trigger (075) relies on.
    await db
      .from('tasks')
      .insert({
        account_id: call.account_id,
        contact_id: call.contact_id,
        conversation_id: call.conversation_id,
        title: `Call back ${contactName ?? 'contact'}${extraction.note ? ` — ${extraction.note}` : ''}`,
        description:
          'Customer asked for a callback at this time during a voice call. Auto-detected from the call transcript — double-check the recording if unsure.',
        due_at: extraction.whenIso,
        assigned_to: assignedAgent,
        source: 'call_callback_request',
        source_call_id: callId,
      })
      .select('id')
  } catch {
    // Best-effort — never let a parsing/insert failure affect the webhook.
  }
}
