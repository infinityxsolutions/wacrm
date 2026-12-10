// ============================================================
// POST /api/v1/plivo-agent-events  (scope: calls:write)
//
// Receives Plivo Agent Studio's per-flow "Event callback" POSTs
// (Hangup URL / Recording URL / Error URL, configured on the flow's
// "Event Callbacks" tab) and logs them into the same `calls` table
// our own Plivo webhook (src/app/api/plivo/webhook) already writes
// to, so a call handled by an Agent Studio flow shows up in the CRM's
// Calls view exactly like one handled by our custom webhook does.
//
// Why this exists: Agent Studio runs the entire call itself (it is
// not our Next.js app answering the phone), so nothing about an
// Agent-Studio-handled call reaches us unless the flow is explicitly
// configured to push it here. There is no "answer" callback to hook
// — a call row is created on first sight (hangup or recording,
// whichever arrives first) rather than at call-start.
//
// Auth: same public-API bearer key as every other /api/v1 route
// (Authorization: Bearer wacrm_live_...), configured as this flow's
// "Bearer Token" auth on each Event Callback URL. The key's scope
// fixes the account — there is no other account hint in Agent
// Studio's payload we could trust instead.
//
// Payload shape (confirmed against the flow builder's own "Response
// Schema" preview for each callback, Dec 2026):
//
//   {
//     "created_at": "<timestamp>",
//     "data": { "object": {
//       "call_uuid": "...",
//       "event_name": "hangup" | "recording" | "error",
//       "event_data": {
//         // hangup:
//         "call_duration": "...",
//         "Start.call.from": "...", "Start.call.to": "...",
//         "Start.call.direction": "...", ...
//         // recording:
//         "recording_url": "...", "transcription": "..."
//       }
//     } },
//     "id": "<event id>"
//   }
//
// Agent Studio's own variable templating stringifies every value
// (even numbers/booleans come through as strings), so every field
// read below is coerced rather than trusted to already be the right
// type.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import type { ChatMessage } from '@/lib/ai/types';

interface AgentStudioEventBody {
  data?: {
    object?: {
      call_uuid?: string;
      event_name?: string;
      event_data?: Record<string, unknown>;
    };
  };
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'calls:write');

    const body = (await request.json().catch(() => null)) as AgentStudioEventBody | null;
    const obj = body?.data?.object;
    const callUuid = obj?.call_uuid;
    const eventName = obj?.event_name;
    const eventData = obj?.event_data ?? {};

    if (!callUuid || !eventName) {
      return fail('bad_request', "Missing 'data.object.call_uuid' or 'event_name'", 400);
    }

    const { data: existing } = await ctx.supabase
      .from('calls')
      .select('id')
      .eq('account_id', ctx.accountId)
      .eq('plivo_call_uuid', callUuid)
      .maybeSingle();

    if (eventName === 'hangup') {
      const fromNumber = str(eventData['Start.call.from']);
      const toNumber = str(eventData['Start.call.to']);
      // Agent Studio's own direction string ("inbound"/"outbound") —
      // default to inbound (the only trigger our flows use today) if
      // it's ever missing rather than guessing from from/to.
      const direction = str(eventData['Start.call.direction']) === 'outbound' ? 'outbound' : 'inbound';
      const durationSeconds = Number(eventData['call_duration']) || 0;
      // No separate "answered"/"no-answer" signal in this payload —
      // treat zero duration as missed, same convention the existing
      // Plivo webhook uses for NO_ANSWER/UNANSWERED.
      const status = durationSeconds > 0 ? 'completed' : 'missed';

      if (existing) {
        await ctx.supabase
          .from('calls')
          .update({ status, duration_seconds: durationSeconds, ended_at: new Date().toISOString() })
          .eq('id', existing.id);
      } else {
        await ctx.supabase.from('calls').insert({
          account_id: ctx.accountId,
          phone_number_id: toNumber || fromNumber || 'unknown',
          provider: 'plivo',
          direction,
          status,
          pstn_number: direction === 'inbound' ? fromNumber : toNumber,
          plivo_call_uuid: callUuid,
          duration_seconds: durationSeconds,
          started_at: new Date().toISOString(),
          ended_at: new Date().toISOString(),
        });
      }
    } else if (eventName === 'recording') {
      const recordingUrl = str(eventData['recording_url']) || null;
      const transcription = str(eventData['transcription']);
      // Agent Studio hands back one block of text, not our own
      // turn-by-turn ChatMessage[] shape — stored as a single entry
      // so it still renders on the Calls detail view's transcript panel.
      const transcript: ChatMessage[] | undefined = transcription
        ? [{ role: 'assistant', content: transcription }]
        : undefined;

      if (existing) {
        await ctx.supabase
          .from('calls')
          .update({
            recording_url: recordingUrl,
            ...(transcript ? { ai_transcript: transcript } : {}),
          })
          .eq('id', existing.id);
      } else {
        // Recording can in principle arrive before hangup — create a
        // minimal row rather than drop the data; the hangup event
        // (when it lands) fills in duration/status on the same row.
        await ctx.supabase.from('calls').insert({
          account_id: ctx.accountId,
          phone_number_id: 'unknown',
          provider: 'plivo',
          direction: 'inbound',
          status: 'completed',
          plivo_call_uuid: callUuid,
          recording_url: recordingUrl,
          ai_transcript: transcript,
        });
      }
    }
    // 'error' events: acknowledged but not persisted for now — nothing
    // in the CRM schema today models a failed-flow-run reason.

    return ok({ received: true });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
