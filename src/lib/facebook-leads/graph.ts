/**
 * Minimal Meta Graph API calls for Facebook Lead Ads — just enough to
 * verify a Page Access Token and fetch one lead's full field_data once
 * the `leadgen` webhook tells us its id. No SDK: two endpoints.
 *
 * Requires the Page Access Token to carry the `leads_retrieval`
 * permission, which needs Meta App Review on a live (non-dev-mode) app
 * — an owner-only step, same as every other Meta permission this app
 * already depends on (WABA messaging, Instagram messaging).
 */

const GRAPH_BASE = 'https://graph.facebook.com/v21.0'

export class GraphApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: unknown,
  ) {
    super(message)
    this.name = 'GraphApiError'
  }
}

async function graphFetch(path: string, accessToken: string): Promise<unknown> {
  const url = `${GRAPH_BASE}${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(accessToken)}`
  const res = await fetch(url)
  const body = await res.json()
  if (!res.ok) {
    const message = (body as { error?: { message?: string } } | null)?.error?.message ?? `Graph API error (${res.status})`
    throw new GraphApiError(message, res.status, body)
  }
  return body
}

/**
 * Which Page webhook fields GrowthXAi needs, from the features switched on.
 * Lead Ads is always on for a connected Page.
 */
export function pageWebhookFields(opts: { messengerEnabled: boolean; commentsAiEnabled: boolean }): string[] {
  const fields = ['leadgen']
  if (opts.messengerEnabled) fields.push('messages', 'messaging_postbacks')
  if (opts.commentsAiEnabled) fields.push('feed')
  return fields
}

export type PageSubscriptionResult = { ok: true; fields: string[] } | { ok: false; fields: string[]; error: string }

/**
 * Subscribe the GrowthXAi app to a Page's webhooks
 * (POST /{page-id}/subscribed_apps). Without this, Meta never sends the
 * Page's leads, messages or comments, even with a valid token. Needs
 * pages_manage_metadata on the Page token. Never throws: the caller saves
 * the settings either way and shows the result.
 */
export async function subscribePageWebhooks(
  pageId: string,
  accessToken: string,
  fields: string[],
): Promise<PageSubscriptionResult> {
  try {
    const url = `${GRAPH_BASE}/${pageId}/subscribed_apps?${new URLSearchParams({
      subscribed_fields: fields.join(','),
      access_token: accessToken,
    })}`
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(15000) })
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string } }
    if (res.ok && body.success === true) return { ok: true, fields }
    return { ok: false, fields, error: body.error?.message ?? `Meta returned ${res.status}` }
  } catch {
    return { ok: false, fields, error: 'Could not reach Meta' }
  }
}

/**
 * Turn whatever token the owner pasted (a system-user or user token, or
 * already a Page token) into that Page's own access token:
 * GET /{page-id}?fields=access_token. Meta returns the Page token when the
 * token's owner can manage the Page. Subscribing the Page and sending
 * Messenger replies need the Page token itself (error #210 otherwise).
 * Returns null when Meta gives no Page token, so the caller keeps the
 * pasted one.
 */
export async function resolvePageAccessToken(pageId: string, accessToken: string): Promise<string | null> {
  try {
    const data = (await graphFetch(`/${pageId}?fields=access_token`, accessToken)) as { access_token?: string }
    const token = data.access_token?.trim()
    return token ? token : null
  } catch {
    return null
  }
}

/** Used by the Settings "Test connection" button. */
export async function verifyPageAccessToken(pageId: string, accessToken: string): Promise<{ name: string }> {
  const data = (await graphFetch(`/${pageId}?fields=name`, accessToken)) as { name?: string }
  return { name: data.name ?? pageId }
}

export interface LeadFieldDatum {
  name: string
  /** Meta leaves this out for some fields, such as `inbox_url`. */
  values?: string[]
}

export interface FetchedLead {
  id: string
  formId: string | null
  adId: string | null
  campaignId: string | null
  campaignName: string | null
  adsetName: string | null
  adName: string | null
  platform: string | null
  createdTime: string | null
  fieldData: LeadFieldDatum[]
}

export interface RawLead {
  id: string
  form_id?: string
  ad_id?: string
  campaign_id?: string
  campaign_name?: string
  adset_name?: string
  ad_name?: string
  platform?: string
  created_time?: string
  field_data?: LeadFieldDatum[]
}

const BASE_LEAD_FIELDS = 'id,form_id,ad_id,created_time,field_data'
const ATTRIBUTION_FIELDS = 'campaign_id,campaign_name,adset_name,ad_name,platform'

/** Meta caps stored names; keep them well inside the column limit. */
const trimName = (v: string | undefined): string | null => {
  const t = v?.trim()
  return t ? t.slice(0, 300) : null
}

/**
 * Fetches one lead's full submitted-form data by its leadgen_id (from the webhook
 * payload). It also asks for the campaign, ad set and ad names so results can be
 * grouped by campaign. Those extra fields can be refused when the token lacks
 * ads access, so the lead is retried with the basic fields rather than lost.
 */
export async function fetchLead(
  leadgenId: string,
  pageAccessToken: string,
  /** The owner's own token. A Page token is answered without the ad and campaign, so this one is tried first. */
  adsToken: string | null = null,
): Promise<FetchedLead> {
  if (adsToken) {
    try {
      const withAd = (await graphFetch(`/${leadgenId}?fields=${BASE_LEAD_FIELDS},${ATTRIBUTION_FIELDS}`, adsToken)) as RawLead
      if (withAd.field_data) return toFetchedLead(withAd)
    } catch {
      // Fall through to the Page token: the lead matters more than its campaign.
    }
  }
  let data: RawLead
  try {
    data = (await graphFetch(
      `/${leadgenId}?fields=${BASE_LEAD_FIELDS},${ATTRIBUTION_FIELDS}`,
      pageAccessToken,
    )) as RawLead
  } catch {
    data = (await graphFetch(`/${leadgenId}?fields=${BASE_LEAD_FIELDS}`, pageAccessToken)) as RawLead
  }
  return toFetchedLead(data)
}

export function toFetchedLead(data: RawLead): FetchedLead {
  return {
    id: data.id,
    formId: data.form_id ?? null,
    adId: data.ad_id ?? null,
    campaignId: data.campaign_id ?? null,
    campaignName: trimName(data.campaign_name),
    adsetName: trimName(data.adset_name),
    adName: trimName(data.ad_name),
    platform: trimName(data.platform)?.slice(0, 40) ?? null,
    createdTime: data.created_time ?? null,
    fieldData: data.field_data ?? [],
  }
}

export interface AdInfo {
  campaignId: string | null
  campaignName: string | null
  adsetName: string | null
  adName: string | null
}

/** The ad's own, ad set and campaign names. Needs a token with ads_read on the ad account. Null when Meta names no campaign. */
export async function fetchAdInfo(adId: string, token: string): Promise<AdInfo | null> {
  const data = (await graphFetch(`/${encodeURIComponent(adId)}?fields=name,adset{name},campaign{id,name}`, token)) as {
    name?: string
    adset?: { name?: string }
    campaign?: { id?: string; name?: string }
  }
  const campaignName = trimName(data.campaign?.name)
  if (!campaignName) return null
  return {
    campaignId: data.campaign?.id ?? null,
    campaignName,
    adsetName: trimName(data.adset?.name),
    adName: trimName(data.name),
  }
}

/** Whether this token was given permission to read ads, which campaign names need. */
export async function canReadAds(token: string): Promise<boolean> {
  try {
    const { data } = (await graphFetch('/me/permissions', token)) as { data?: { permission: string; status: string }[] }
    return (data ?? []).some((p) => p.status === 'granted' && (p.permission === 'ads_read' || p.permission === 'ads_management'))
  } catch {
    return false
  }
}

interface Paged<T> {
  data?: T[]
  paging?: { next?: string }
}

/** Follow Meta's `paging.next` links (they carry the token already), up to `maxItems`. */
async function graphFetchAll<T>(firstPath: string, accessToken: string, maxItems: number): Promise<T[]> {
  const out: T[] = []
  let page = (await graphFetch(firstPath, accessToken)) as Paged<T>
  for (;;) {
    out.push(...(page.data ?? []))
    const next = page.paging?.next
    if (!next || out.length >= maxItems || !next.startsWith('https://graph.facebook.com/')) break
    const res = await fetch(next, { signal: AbortSignal.timeout(20000) })
    const body = await res.json()
    if (!res.ok) {
      const message = (body as { error?: { message?: string } } | null)?.error?.message ?? `Graph API error (${res.status})`
      throw new GraphApiError(message, res.status, body)
    }
    page = body as Paged<T>
  }
  return out.slice(0, maxItems)
}

export interface LeadForm {
  id: string
  name: string | null
  status: string | null
}

/** The Page's Instant Forms (active and archived: an archived form can still hold recent leads). */
export async function listLeadForms(pageId: string, pageAccessToken: string, maxForms = 200): Promise<LeadForm[]> {
  const rows = await graphFetchAll<{ id: string; name?: string; status?: string }>(
    `/${pageId}/leadgen_forms?fields=id,name,status&limit=100`,
    pageAccessToken,
    maxForms,
  )
  return rows.map((r) => ({ id: r.id, name: r.name ?? null, status: r.status ?? null }))
}

/**
 * A form's leads submitted after `sinceUnix` (seconds), newest first, with the
 * same fields the webhook path fetches. Falls back to the basic fields when the
 * token may not read campaign names.
 */
export async function listFormLeads(
  formId: string,
  pageAccessToken: string,
  sinceUnix: number,
  maxLeads = 500,
): Promise<FetchedLead[]> {
  const filtering = encodeURIComponent(
    JSON.stringify([{ field: 'time_created', operator: 'GREATER_THAN', value: Math.floor(sinceUnix) }]),
  )
  const path = (fields: string) => `/${formId}/leads?fields=${fields}&filtering=${filtering}&limit=100`
  let rows: RawLead[]
  try {
    rows = await graphFetchAll<RawLead>(path(`${BASE_LEAD_FIELDS},${ATTRIBUTION_FIELDS}`), pageAccessToken, maxLeads)
  } catch {
    rows = await graphFetchAll<RawLead>(path(BASE_LEAD_FIELDS), pageAccessToken, maxLeads)
  }
  return rows.map(toFetchedLead)
}

/**
 * Lead-form field names vary by what the advertiser configured
 * (Meta's standard fields are consistent, e.g. `full_name`, `email`,
 * `phone_number`, but custom questions can be named anything). Pull
 * out what a contact record needs and leave the rest in field_data for
 * the record.
 */
export function extractContactFields(fieldData: LeadFieldDatum[]): {
  name: string | null
  phone: string | null
  email: string | null
} {
  const get = (names: string[]): string | null => {
    for (const f of fieldData) {
      const value = f.values?.[0]
      if (names.includes(f.name.toLowerCase()) && value) return value
    }
    return null
  }
  return {
    name: get(['full_name', 'first_name', 'name']),
    phone: get(['phone_number', 'phone']),
    email: get(['email']),
  }
}

export interface AdAccount {
  id: string
  name: string
  currency: string
}

/** The ad account that pays for an ad. Needs `ads_read`. */
export async function fetchAdAccountOf(adId: string, token: string): Promise<AdAccount | null> {
  const ad = (await graphFetch(`/${encodeURIComponent(adId)}?fields=account_id`, token)) as { account_id?: string }
  if (!ad.account_id) return null
  const id = `act_${ad.account_id.replace(/^act_/, '')}`
  const account = (await graphFetch(`/${id}?fields=name,currency`, token)) as { name?: string; currency?: string }
  return { id, name: account.name ?? id, currency: account.currency ?? 'INR' }
}

/** What an ad account spent per day, `since` and `until` included (YYYY-MM-DD, in the ad account's own time zone). */
export async function fetchDailySpend(adAccountId: string, since: string, until: string, token: string): Promise<{ day: string; spend: number }[]> {
  const q = new URLSearchParams({
    fields: 'spend',
    level: 'account',
    time_increment: '1',
    time_range: JSON.stringify({ since, until }),
    limit: '200',
  })
  const rows = await graphFetchAll<{ date_start?: string; spend?: string }>(`/${adAccountId}/insights?${q}`, token, 1200)
  return rows.flatMap((r) => (r.date_start ? [{ day: r.date_start, spend: Number(r.spend) || 0 }] : []))
}
