import { NextResponse } from 'next/server'

/**
 * Shared by every Plivo callback route (the main AI answer_url webhook
 * and the human-bridge answer_url) — previously duplicated only in
 * src/app/api/plivo/webhook/route.ts, pulled out once a second route
 * (src/app/api/plivo/bridge/[id]/route.ts) needed the same two helpers.
 */

export function xmlResponse(xml: string) {
  // Plivo's XML parser takes its charset from the HTTP header, not just
  // the <?xml?> prolog; without an explicit charset here it has rejected
  // UTF-8 bodies containing multi-byte punctuation (em dash, curly quotes
  // from AI-generated text) as "Invalid Answer XML" and hung up on the
  // caller with a busy tone.
  return new NextResponse(xml, { headers: { 'Content-Type': 'text/xml; charset=UTF-8' } })
}

/**
 * What the Record API's callback says. Its fields are in snake_case (record_url, call_uuid), unlike
 * every other Plivo callback, and may come as one JSON field called "response".
 */
export function recordingFields(fields: Record<string, string>): { callUuid: string; url: string; seconds: number } | null {
  let f: Record<string, unknown> = fields
  if (fields.response) {
    try {
      const parsed: unknown = JSON.parse(fields.response)
      if (parsed && typeof parsed === 'object') f = { ...fields, ...(parsed as Record<string, unknown>) }
    } catch {
      // Not JSON: the plain fields are all there is.
    }
  }
  const text = (...names: string[]) => names.map((n) => f[n]).find((v): v is string => typeof v === 'string' && v !== '') ?? ''
  const callUuid = text('call_uuid', 'CallUUID')
  const url = text('record_url', 'recording_url', 'RecordUrl', 'RecordingUrl')
  const seconds = Number(f.recording_duration ?? f.RecordingDuration ?? f.Duration ?? 0)
  return callUuid && url ? { callUuid, url, seconds: seconds > 0 ? Math.round(seconds) : 0 } : null
}

export async function formFields(req: Request): Promise<Record<string, string>> {
  // Plivo posts application/x-www-form-urlencoded for every callback
  // (answer_url, GetInput action, hangup_url) — never JSON.
  const form = await req.formData()
  const out: Record<string, string> = {}
  for (const [k, v] of form.entries()) out[k] = String(v)
  return out
}
