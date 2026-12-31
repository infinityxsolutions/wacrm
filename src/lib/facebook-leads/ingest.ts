import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchLead, extractContactFields, type FetchedLead } from '@/lib/facebook-leads/graph'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'
import { openLeadDeal } from '@/lib/pipeline/lead-deal'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { pickServiceFromAd, pickServiceFromFields } from '@/lib/first-touch/first-touch'
import { onNewLead } from '@/lib/callbacks/new-lead'
import { notifyOwners } from '@/lib/owner-alerts/send'
import { formQuestions, tagAdLead } from '@/lib/leads/auto-tag'
import { loadAdsToken, saveContactCampaign } from '@/lib/leads/campaigns'

// ============================================================
// One lead form lead into the CRM. Used by the `leadgen` webhook and by
// the sync that pulls recent leads straight from the Page's lead forms
// (lib/facebook-leads/sync.ts), so a lead missed by one is caught by the
// other and the same rules apply either way:
//   - a lead already saved in full is never handled twice (leadgen_id);
//   - a lead whose details Meta would not give us is still recorded
//     (fetch_error) and completed the next time it is seen;
//   - a contact is created only with a phone number (contacts.phone is
//     required); without one the lead is kept in facebook_leads only;
//   - a lead that reaches us more than a day after it was submitted (a
//     missed webhook caught by the sync) still becomes a contact, a deal
//     and an owner alert, but gets no automations, instant welcome or AI
//     call-back: those would surprise someone who asked days ago.
// ============================================================

export type IngestResult = 'added' | 'duplicate' | 'fetch_failed'

/** Older than this when it reaches the CRM: saved and alerted, not auto-messaged. */
export const LATE_LEAD_MS = 24 * 60 * 60 * 1000

export function isLateLead(createdTime: string | null | undefined, now: number = Date.now()): boolean {
  if (!createdTime) return false
  const t = Date.parse(createdTime)
  return Number.isFinite(t) && now - t > LATE_LEAD_MS
}

export interface IngestInput {
  accountId: string
  pageAccessToken: string
  leadgenId: string
  pageId: string | null
  /** Already fetched (the sync gets the full lead from the form listing). */
  lead?: FetchedLead
}

const errorText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err ?? 'unknown error')).slice(0, 500)

export async function ingestLead(db: SupabaseClient, input: IngestInput): Promise<IngestResult> {
  const { accountId, leadgenId } = input

  // Idempotency: Meta retries webhook deliveries that don't 200 fast enough,
  // and the sync sees the same leads again. A row saved in full is done; a row
  // saved after a failed fetch is completed now.
  const { data: already } = await db
    .from('facebook_leads')
    .select('id, fetch_error')
    .eq('leadgen_id', leadgenId)
    .maybeSingle()
  const existing = already as { id: string; fetch_error?: string | null } | null
  if (existing && !existing.fetch_error) return 'duplicate'

  let lead: FetchedLead
  if (input.lead) {
    lead = input.lead
  } else {
    try {
      lead = await fetchLead(leadgenId, input.pageAccessToken, await loadAdsToken(db, accountId))
    } catch (err) {
      const fetchError = errorText(err)
      console.error('[facebook-leads] could not fetch lead', leadgenId, fetchError)
      if (existing) {
        await db.from('facebook_leads').update({ fetch_error: fetchError }).eq('id', existing.id)
      } else {
        const { error } = await db.from('facebook_leads').insert({
          account_id: accountId,
          leadgen_id: leadgenId,
          page_id: input.pageId,
          fetch_error: fetchError,
        })
        if (error && !isUniqueViolation(error)) {
          console.error('[facebook-leads] could not record the failed lead', leadgenId, error.message)
        }
      }
      return 'fetch_failed'
    }
  }

  const { name, phone, email } = extractContactFields(lead.fieldData)
  const late = isLateLead(lead.createdTime)
  const service = pickServiceFromAd([lead.adName, lead.adsetName, lead.campaignName]) ?? pickServiceFromFields(lead.fieldData)

  let contactId: string | null = null
  if (phone) {
    const normalized = normalizePhone(phone)
    if (normalized) {
      const found = await findExistingContact(db, accountId, phone)
      if (found) {
        contactId = found.id
      } else {
        const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', accountId).single()
        const { data: created, error: createErr } = await db
          .from('contacts')
          .insert({
            account_id: accountId,
            user_id: (account as { owner_user_id?: string } | null)?.owner_user_id,
            name: name ?? 'Facebook lead',
            phone,
            email: email ?? null,
            source: 'facebook_lead_ad',
          })
          .select('id')
          .single()
        if (createErr && !isUniqueViolation(createErr)) {
          console.error('[facebook-leads] contact insert failed', createErr)
        } else if (created) {
          contactId = (created as { id: string }).id
        } else if (isUniqueViolation(createErr)) {
          // Lost a race with another delivery for the same phone — look it up fresh.
          const retry = await findExistingContact(db, accountId, phone)
          contactId = retry?.id ?? null
        }
      }
    }
  }

  const leadRow = {
    account_id: accountId,
    contact_id: contactId,
    leadgen_id: leadgenId,
    form_id: lead.formId,
    ad_id: lead.adId,
    campaign_id: lead.campaignId,
    campaign_name: lead.campaignName,
    adset_name: lead.adsetName,
    ad_name: lead.adName,
    platform: lead.platform,
    page_id: input.pageId,
    field_data: lead.fieldData,
  }
  if (existing) {
    await db.from('facebook_leads').update({ ...leadRow, fetch_error: null }).eq('id', existing.id)
  } else {
    const { error: leadErr } = await db.from('facebook_leads').insert(leadRow)
    // The webhook and the sync handled the same lead at the same moment: the
    // other one saved it and runs the steps below, so stop here.
    if (leadErr && isUniqueViolation(leadErr)) return 'duplicate'
    if (leadErr) console.error('[facebook-leads] lead insert failed', leadgenId, leadErr.message)
  }

  // Remember the ad on the contact, so the AI knows which ad's offer applies when they reply.
  // Best-effort: losing the ad must never lose the lead.
  if (contactId && lead.adId) {
    const { error: adError } = await db
      .from('contacts')
      .update({ ad_id: lead.adId, ad_headline: service ?? lead.adName, ad_clicked_at: new Date().toISOString() })
      .eq('id', contactId)
    if (adError) console.error('[facebook-leads] saving the ad source failed:', adError.message)
  }

  // Campaign and tags, so the lead shows up under its ad. Both best-effort.
  if (contactId) {
    if (lead.adId || lead.formId) await saveContactCampaign(db, contactId, lead)
    await tagAdLead(db, {
      accountId,
      contactId,
      texts: [formQuestions(lead.fieldData), service, lead.adName, lead.adsetName, lead.campaignName],
    })
  }

  // Only a NEW contact should fire new_contact_created — an existing
  // contact filling the same form again (or two overlapping lead ads)
  // shouldn't re-trigger onboarding automations for them.
  if (contactId && !late) {
    const { data: contact } = await db.from('contacts').select('created_at').eq('id', contactId).single()
    const createdAt = (contact as { created_at?: string } | null)?.created_at
    const justCreated = createdAt && Date.now() - new Date(createdAt).getTime() < 60_000
    if (justCreated) {
      await runAutomationsForTrigger({ accountId, triggerType: 'new_contact_created', contactId })
    }
  }

  // Open a deal in the stage the owner chose for new leads (none chosen = no deal).
  if (contactId) {
    const { data: dest } = await db
      .from('facebook_leads_config')
      .select('lead_pipeline_id, lead_stage_id')
      .eq('account_id', accountId)
      .maybeSingle()
    const d = dest as { lead_pipeline_id?: string | null; lead_stage_id?: string | null } | null
    await openLeadDeal(db, {
      accountId,
      contactId,
      pipelineId: d?.lead_pipeline_id,
      stageId: d?.lead_stage_id,
      title: `Lead ad: ${name ?? 'Facebook lead'}${lead.adName ? ` (${lead.adName})` : ''}`,
    })
  }

  // A late lead: tell the owners so someone calls, but send nothing to the lead.
  if (contactId && late) {
    await notifyOwners(db, accountId, { event: 'new_lead', contactId, source: 'facebook_lead_ad', askedAbout: service ?? null })
    return 'added'
  }

  // Instant first WhatsApp message (and owner alerts), when switched on. Best-effort: a failure
  // here is recorded in the first-touch log and must never lose the lead we just saved.
  if (contactId) {
    try {
      await onNewLead(db, { accountId, contactId, source: 'facebook_lead_ad', service })
    } catch (err) {
      console.error('[facebook-leads] first touch failed:', err instanceof Error ? err.message : err)
    }
  }

  return 'added'
}
