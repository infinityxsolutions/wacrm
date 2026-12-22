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

export async function formFields(req: Request): Promise<Record<string, string>> {
  // Plivo posts application/x-www-form-urlencoded for every callback
  // (answer_url, GetInput action, hangup_url) — never JSON.
  const form = await req.formData()
  const out: Record<string, string> = {}
  for (const [k, v] of form.entries()) out[k] = String(v)
  return out
}
