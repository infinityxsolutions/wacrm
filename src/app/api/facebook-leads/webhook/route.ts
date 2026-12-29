import { NextResponse } from 'next/server'
import { verifyMetaWebhookSignature, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { findAccountByPageId, supabaseAdmin } from '@/lib/facebook-leads/config'
import { fetchLead, extractContactFields } from '@/lib/facebook-leads/graph'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { openLeadDeal } from '@/lib/pipeline/lead-deal'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { pickServiceFromAd, pickServiceFromFields } from '@/lib/first-touch/first-touch'
import { onNewLead } from '@/lib/callbacks/new-lead'
import { formQuestions, tagAdLead } from '@/lib/leads/auto-tag'
import { loadAdsToken, saveContactCampaign } from '@/lib/leads/campaigns'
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

  const db = supabaseAdmin()

  // Idempotency: Meta retries webhook deliveries that don't 200 fast
  // enough, and the unique index on leadgen_id makes a replay a no-op.
  const { data: already } = await db
    .from('facebook_leads')
    .select('id')
    .eq('leadgen_id', value.leadgen_id)
    .maybeSingle()
  if (already) return

  const lead = await fetchLead(value.leadgen_id, lookup.pageAccessToken, await loadAdsToken(db, lookup.accountId))
  const { name, phone, email } = extractContactFields(lead.fieldData)
  const service = pickServiceFromAd([lead.adName, lead.adsetName, lead.campaignName]) ?? pickServiceFromFields(lead.fieldData)

  let contactId: string | null = null
  if (phone) {
    const normalized = normalizePhone(phone)
    if (normalized) {
      const existing = await findExistingContact(db, lookup.accountId, phone)
      if (existing) {
        contactId = existing.id
      } else {
        const { data: account } = await db
          .from('accounts')
          .select('owner_user_id')
          .eq('id', lookup.accountId)
          .single()
        const { data: created, error: createErr } = await db
          .from('contacts')
          .insert({
            account_id: lookup.accountId,
            user_id: account?.owner_user_id,
            name: name ?? 'Facebook lead',
            phone,
            email: email ?? null,
            source: 'facebook_lead_ad',
          })
          .select('id')
          .single()
        if (createErr && !isUniqueViolation(createErr)) {
          console.error('[facebook-leads/webhook] contact insert failed', createErr)
        } else if (created) {
          contactId = created.id
        } else if (isUniqueViolation(createErr)) {
          // Lost a race with another delivery for the same phone — look it up fresh.
          const retry = await findExistingContact(db, lookup.accountId, phone)
          contactId = retry?.id ?? null
        }
      }
    }
  }

  await db.from('facebook_leads').insert({
    account_id: lookup.accountId,
    contact_id: contactId,
    leadgen_id: value.leadgen_id,
    form_id: lead.formId,
    ad_id: lead.adId,
    campaign_id: lead.campaignId,
    campaign_name: lead.campaignName,
    adset_name: lead.adsetName,
    ad_name: lead.adName,
    platform: lead.platform,
    page_id: value.page_id,
    field_data: lead.fieldData,
  })

  // Remember the ad on the contact, so the AI knows which ad's offer applies when they reply.
  // Best-effort: losing the ad must never lose the lead.
  if (contactId && lead.adId) {
    const { error: adError } = await db
      .from('contacts')
      .update({ ad_id: lead.adId, ad_headline: service ?? lead.adName, ad_clicked_at: new Date().toISOString() })
      .eq('id', contactId)
    if (adError) console.error('[facebook-leads/webhook] saving the ad source failed:', adError.message)
  }

  // Campaign and tags, so the lead shows up under its ad. Both best-effort.
  if (contactId) {
    if (lead.adId || lead.formId) await saveContactCampaign(db, contactId, lead)
    await tagAdLead(db, {
      accountId: lookup.accountId,
      contactId,
      texts: [formQuestions(lead.fieldData), service, lead.adName, lead.adsetName, lead.campaignName],
    })
  }

  // Only a NEW contact should fire new_contact_created — an existing
  // contact filling the same form again (or two overlapping lead ads)
  // shouldn't re-trigger onboarding automations for them.
  if (contactId) {
    const { data: contact } = await db
      .from('contacts')
      .select('created_at')
      .eq('id', contactId)
      .single()
    const justCreated = contact && Date.now() - new Date(contact.created_at).getTime() < 60_000
    if (justCreated) {
      await runAutomationsForTrigger({
        accountId: lookup.accountId,
        triggerType: 'new_contact_created',
        contactId,
      })
    }
  }

  // Open a deal in the stage the owner chose for new leads (none chosen = no deal).
  if (contactId) {
    const { data: dest } = await db
      .from('facebook_leads_config')
      .select('lead_pipeline_id, lead_stage_id')
      .eq('account_id', lookup.accountId)
      .maybeSingle()
    const d = dest as { lead_pipeline_id?: string | null; lead_stage_id?: string | null } | null
    await openLeadDeal(db, {
      accountId: lookup.accountId,
      contactId,
      pipelineId: d?.lead_pipeline_id,
      stageId: d?.lead_stage_id,
      title: `Lead ad: ${name ?? 'Facebook lead'}${lead.adName ? ` (${lead.adName})` : ''}`,
    })
  }

  // Instant first WhatsApp message, when the owner switched it on. Best-effort: a failure here
  // is recorded in the first-touch log and must never lose the lead we just saved.
  if (contactId) {
    try {
      await onNewLead(db, { accountId: lookup.accountId, contactId, source: 'facebook_lead_ad', service })
    } catch (err) {
      console.error('[facebook-leads/webhook] first touch failed:', err instanceof Error ? err.message : err)
    }
  }
}
