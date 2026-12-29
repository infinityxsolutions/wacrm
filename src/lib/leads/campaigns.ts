import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { fetchAdInfo, fetchLead, type AdInfo } from '@/lib/facebook-leads/graph'

// Fills in the campaign behind each ad lead. WhatsApp only sends the ad's id, and Meta leaves the
// ad out of a form lead when the token may not see it, so the names are looked up afterwards.

const RETRY_AFTER_MS = 24 * 60 * 60 * 1000
const MAX_ADS_PER_RUN = 10
const MAX_FORM_LEADS_PER_RUN = 20

/** The token the owner pasted, which can read ads. Null when there is none (or before migration 119). */
export async function loadAdsToken(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data, error } = await db
    .from('facebook_leads_config')
    .select('ads_token_encrypted')
    .eq('account_id', accountId)
    .maybeSingle()
  const stored = (data as { ads_token_encrypted?: string | null } | null)?.ads_token_encrypted
  if (error || !stored) return null
  try {
    return decrypt(stored)
  } catch {
    return null
  }
}

/**
 * Saves the campaign on the contact. A lead that arrived without its ad only records its form, so
 * it cannot wipe a campaign we already know. Best effort: never throws.
 */
export async function saveContactCampaign(
  db: SupabaseClient,
  contactId: string,
  info: { adId: string | null; campaignId: string | null; campaignName: string | null; adsetName: string | null; adName: string | null; formId?: string | null },
): Promise<void> {
  const { error } = await db
    .from('contacts')
    .update({
      ...(info.adId
        ? { campaign_id: info.campaignId, campaign_name: info.campaignName, adset_name: info.adsetName, ad_name: info.adName }
        : {}),
      ...(info.formId ? { lead_form_id: info.formId } : {}),
    })
    .eq('id', contactId)
  if (error) console.error('[leads] saving the campaign failed:', error.message)
}

/** Someone who comes back through a different ad: drop the old campaign so the new one is looked up. */
export async function clearCampaignOfOtherAd(db: SupabaseClient, contactId: string, adId: string): Promise<void> {
  const { error } = await db
    .from('contacts')
    .update({ campaign_id: null, campaign_name: null, adset_name: null, ad_name: null, campaign_checked_at: null })
    .eq('id', contactId)
    .neq('ad_id', adId)
  if (error) console.error('[leads] clearing the old campaign failed:', error.message)
}

/** Forget earlier failed look-ups, so a newly saved token is tried on the next run. */
export async function retryCampaigns(db: SupabaseClient, accountId: string): Promise<void> {
  await db.from('contacts').update({ campaign_checked_at: null }).eq('account_id', accountId).is('campaign_name', null)
  await db.from('facebook_leads').update({ attribution_checked_at: null }).eq('account_id', accountId).is('ad_id', null)
}

export interface CampaignRun {
  ads: number
  forms: number
}

/** Looks up missing campaigns, a few per run. Rides on the nurture cron. */
export async function resolveMissingCampaigns(db: SupabaseClient, now: Date = new Date()): Promise<CampaignRun> {
  const tokens = new Map<string, Promise<string | null>>()
  const tokenFor = (accountId: string) => {
    let token = tokens.get(accountId)
    if (!token) tokens.set(accountId, (token = loadAdsToken(db, accountId)))
    return token
  }
  const retryBefore = new Date(now.getTime() - RETRY_AFTER_MS).toISOString()
  const forms = await resolveFormLeads(db, tokenFor, retryBefore, now)
  const ads = await resolveAds(db, tokenFor, retryBefore, now)
  return { ads, forms }
}

type TokenFor = (accountId: string) => Promise<string | null>

/** Form leads Meta sent without their ad: ask again with the token that can see ads. */
async function resolveFormLeads(db: SupabaseClient, tokenFor: TokenFor, retryBefore: string, now: Date): Promise<number> {
  const { data, error } = await db
    .from('facebook_leads')
    .select('id, account_id, contact_id, leadgen_id, form_id')
    .is('ad_id', null)
    .not('form_id', 'is', null)
    .or(`attribution_checked_at.is.null,attribution_checked_at.lt.${retryBefore}`)
    .order('created_at', { ascending: false })
    .limit(MAX_FORM_LEADS_PER_RUN)
  if (error) throw error
  let found = 0
  for (const row of (data ?? []) as { id: string; account_id: string; contact_id: string | null; leadgen_id: string; form_id: string }[]) {
    const token = await tokenFor(row.account_id)
    const lead = token ? await fetchLead(row.leadgen_id, token).catch(() => null) : null
    const checked = { attribution_checked_at: now.toISOString() }
    if (!lead?.adId) {
      await db.from('facebook_leads').update(checked).eq('id', row.id)
      continue
    }
    await db
      .from('facebook_leads')
      .update({
        ...checked,
        ad_id: lead.adId,
        campaign_id: lead.campaignId,
        campaign_name: lead.campaignName,
        adset_name: lead.adsetName,
        ad_name: lead.adName,
      })
      .eq('id', row.id)
    if (row.contact_id) {
      // Only when the contact has no other ad: a later WhatsApp ad click is the newer source.
      await db.from('contacts').update({ ad_id: lead.adId }).eq('id', row.contact_id).is('ad_id', null)
      const { data: contact } = await db.from('contacts').select('ad_id').eq('id', row.contact_id).maybeSingle()
      if ((contact as { ad_id?: string } | null)?.ad_id === lead.adId && lead.campaignName) {
        await saveContactCampaign(db, row.contact_id, { ...lead, formId: row.form_id })
      }
    }
    found++
  }
  return found
}

/** Contacts that know their ad but not its campaign: one look-up per ad, saved on everyone from it. */
async function resolveAds(db: SupabaseClient, tokenFor: TokenFor, retryBefore: string, now: Date): Promise<number> {
  const { data, error } = await db
    .from('contacts')
    .select('account_id, ad_id')
    .not('ad_id', 'is', null)
    .is('campaign_name', null)
    .or(`campaign_checked_at.is.null,campaign_checked_at.lt.${retryBefore}`)
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw error
  const ads = new Map<string, { accountId: string; adId: string }>()
  for (const r of (data ?? []) as { account_id: string; ad_id: string }[]) {
    if (ads.size < MAX_ADS_PER_RUN) ads.set(`${r.account_id}:${r.ad_id}`, { accountId: r.account_id, adId: r.ad_id })
  }
  let found = 0
  for (const { accountId, adId } of ads.values()) {
    const info = (await knownAd(db, accountId, adId)) ?? (await askMeta(await tokenFor(accountId), adId))
    if (info) found++
    const { error: saveError } = await db
      .from('contacts')
      .update({
        campaign_checked_at: now.toISOString(),
        ...(info
          ? { campaign_id: info.campaignId, campaign_name: info.campaignName, adset_name: info.adsetName, ad_name: info.adName }
          : {}),
      })
      .eq('account_id', accountId)
      .eq('ad_id', adId)
      .is('campaign_name', null)
    if (saveError) console.error('[leads] saving campaigns failed:', saveError.message)
  }
  return found
}

/** Another lead from the same ad may already carry the names. */
async function knownAd(db: SupabaseClient, accountId: string, adId: string): Promise<AdInfo | null> {
  for (const table of ['contacts', 'facebook_leads']) {
    const { data } = await db
      .from(table)
      .select('campaign_id, campaign_name, adset_name, ad_name')
      .eq('account_id', accountId)
      .eq('ad_id', adId)
      .not('campaign_name', 'is', null)
      .limit(1)
      .maybeSingle()
    const row = data as { campaign_id: string | null; campaign_name: string; adset_name: string | null; ad_name: string | null } | null
    if (row) return { campaignId: row.campaign_id, campaignName: row.campaign_name, adsetName: row.adset_name, adName: row.ad_name }
  }
  return null
}

async function askMeta(token: string | null, adId: string): Promise<AdInfo | null> {
  if (!token) return null
  try {
    return await fetchAdInfo(adId, token)
  } catch (err) {
    console.warn(`[leads] Meta did not name ad ${adId}:`, err instanceof Error ? err.message : err)
    return null
  }
}
