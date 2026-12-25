import { NextResponse } from 'next/server'
import { verifyMetaWebhookSignature, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { findAccountByPageId, supabaseAdmin } from '@/lib/facebook-leads/config'
import { ingestLead } from '@/lib/facebook-leads/ingest'
import { handleFeedChange } from '@/lib/facebook-comments/handle'
import type { FeedValue } from '@/lib/facebook-comments/comment'
import { handleMessagingEvents, type MessagingEvent } from '@/lib/facebook-messenger/inbound'

/**
 * Meta's Page-level webhook verification handshake (same `hub.mode` /
 * `hub.challenge` / `hub.verify_token` dance as the WhatsApp webhook,
 * but at the App level rather than per-number: one Page webhook
 * subscription in Meta App → Webhooks covers every Page connected
 * under this app, so one app-wide verify token is correct here,
 * unlike whatsapp_config's per-number token).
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

interface LeadgenChange {
  field: string
  value: {
    leadgen_id: string
    page_id: string
    form_id?: string
    ad_id?: string
  } & FeedValue
}
interface LeadgenEntry {
  id: string // page id
  changes?: LeadgenChange[]
  /** Messenger messages: Meta sends every Page event to this one callback URL. */
  messaging?: MessagingEvent[]
}

export async function POST(request: Request) {
  const rawBody = await readCappedBody(request)
  if (rawBody === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })

  const signature = request.headers.get('x-hub-signature-256')
  if (!verifyMetaWebhookSignature(rawBody, signature)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: { entry?: LeadgenEntry[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Meta expects a fast 200 — do the Graph API fetch + DB work, but
  // never let a single bad lead block acknowledging the rest of the
  // batch or cause Meta to retry the whole payload.
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      // Comments on the Page's posts (the `feed` field). Handled only when the owner switched AI
      // comment replies on for this Page; otherwise this does nothing.
      if (change.field === 'feed') {
        try {
          await handleFeedChange(entry.id, change.value)
        } catch (err) {
          console.error('[facebook-leads/webhook] failed to process comment', err)
        }
        continue
      }
      if (change.field !== 'leadgen') continue
      try {
        await handleLead(change.value)
      } catch (err) {
        console.error('[facebook-leads/webhook] failed to process lead', change.value?.leadgen_id, err)
      }
    }
    // Messenger messages arrive here too (this is the app's one Page callback URL).
    // Handled only when Messenger is switched on for this Page.
    await handleMessagingEvents(entry.id, entry.messaging, 'facebook-leads/webhook')
  }

  return NextResponse.json({ status: 'ok' })
}

async function handleLead(value: LeadgenChange['value']): Promise<void> {
  const lookup = await findAccountByPageId(value.page_id)
  if (!lookup) {
    console.warn(`[facebook-leads/webhook] no account connected for Page ${value.page_id}`)
    return
  }
  await ingestLead(supabaseAdmin(), {
    accountId: lookup.accountId,
    pageAccessToken: lookup.pageAccessToken,
    leadgenId: value.leadgen_id,
    pageId: value.page_id,
  })
}
