import { NextResponse } from 'next/server'
import { verifyMetaWebhookSignature, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { handleMessagingEvents, type MessagingEvent } from '@/lib/facebook-messenger/inbound'
import { handleFeedChange } from '@/lib/facebook-comments/handle'
import type { FeedValue } from '@/lib/facebook-comments/comment'

/**
 * Same app-wide verification handshake as the Lead Ads webhook (one
 * Page webhook subscription in the Meta App covers every Page) — see
 * that route's comment. Reuses the same verify token env var: both are
 * subscriptions on the same "Page" webhook object in the same Meta App.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const mode = searchParams.get('hub.mode')
  const challenge = searchParams.get('hub.challenge')
  const verifyToken = searchParams.get('hub.verify_token')
  const expected = process.env.FACEBOOK_LEADS_VERIFY_TOKEN

  if (mode !== 'subscribe' || !challenge || !verifyToken || !expected) {
    return NextResponse.json({ error: 'Missing verification parameters' }, { status: 400 })
  }
  if (!verifyTokenMatches(expected, verifyToken)) {
    return NextResponse.json({ error: 'Verify token mismatch' }, { status: 403 })
  }
  return new NextResponse(challenge, { status: 200 })
}

interface MessengerEntry {
  id: string // page id
  messaging?: MessagingEvent[]
  changes?: { field: string; value: FeedValue }[]
}

export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  const signature = request.headers.get('x-hub-signature-256')
  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: MessengerEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  for (const entry of body.entry ?? []) {
    // Page comments (`feed`). The same comment can also reach the Lead Ads webhook; its unique id
    // makes the second delivery a no-op.
    for (const change of entry.changes ?? []) {
      if (change.field !== 'feed') continue
      try {
        await handleFeedChange(entry.id, change.value)
      } catch (err) {
        console.error('[facebook-messenger/webhook] failed to process comment', err)
      }
    }
    await handleMessagingEvents(entry.id, entry.messaging, 'facebook-messenger/webhook')
  }

  return NextResponse.json({ status: 'ok' })
}
