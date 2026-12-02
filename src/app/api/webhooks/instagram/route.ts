import { NextResponse, after } from 'next/server'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { getEntitlements } from '@/lib/billing/entitlements'
import { createInstagram } from '@/lib/instagram'
import { createInstagramAiDeps } from '@/lib/instagram/ai-deps'
import { processInstagramWebhook } from '@/lib/instagram/processor'
import { verifyInstagramSignature, verifyTokenMatches } from '@/lib/instagram/signature'
import { platformDb } from '@/lib/platform/admin'

export const maxDuration = 60
const MAX_BYTES = 2 * 1024 * 1024

/** GET — Meta's subscription handshake (hub.verify_token / hub.challenge). */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams
  const challenge = q.get('hub.challenge')
  if (
    q.get('hub.mode') === 'subscribe' &&
    challenge &&
    verifyTokenMatches(process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN, q.get('hub.verify_token'))
  ) {
    return new NextResponse(challenge, { status: 200, headers: { 'content-type': 'text/plain' } })
  }
  return NextResponse.json({ error: 'Invalid token' }, { status: 403 })
}

/**
 * POST — Instagram events (DMs, comments). Authenticated only by Meta's HMAC
 * signature of the raw body. Answers 200 straight away and does the work
 * after the response, so Meta never times out and retries.
 */
export async function POST(request: Request) {
  const raw = await readCappedBody(request, MAX_BYTES)
  if (raw === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  if (!verifyInstagramSignature(raw, request.headers.get('x-hub-signature-256'))) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  after(async () => {
    const db = platformDb()
    try {
      const summary = await processInstagramWebhook(
        {
          db,
          api: createInstagram(),
          ai: createInstagramAiDeps(db),
          crypto: { encrypt, decrypt },
          isWritable: async (accountId) => (await getEntitlements(db, accountId))?.writable ?? true,
        },
        body,
      )
      if (summary.failed > 0) console.error('[instagram webhook] finished with failures:', summary)
    } catch (err) {
      console.error('[instagram webhook] processing failed:', err)
    }
  })
  return NextResponse.json({ received: true })
}
