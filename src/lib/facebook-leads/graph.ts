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

/** Used by the Settings "Test connection" button. */
export async function verifyPageAccessToken(pageId: string, accessToken: string): Promise<{ name: string }> {
  const data = (await graphFetch(`/${pageId}?fields=name`, accessToken)) as { name?: string }
  return { name: data.name ?? pageId }
}

export interface LeadFieldDatum {
  name: string
  values: string[]
}

export interface FetchedLead {
  id: string
  formId: string | null
  adId: string | null
  createdTime: string | null
  fieldData: LeadFieldDatum[]
}

/** Fetches one lead's full submitted-form data by its leadgen_id (from the webhook payload). */
export async function fetchLead(leadgenId: string, pageAccessToken: string): Promise<FetchedLead> {
  const data = (await graphFetch(
    `/${leadgenId}?fields=id,form_id,ad_id,created_time,field_data`,
    pageAccessToken,
  )) as {
    id: string
    form_id?: string
    ad_id?: string
    created_time?: string
    field_data?: LeadFieldDatum[]
  }
  return {
    id: data.id,
    formId: data.form_id ?? null,
    adId: data.ad_id ?? null,
    createdTime: data.created_time ?? null,
    fieldData: data.field_data ?? [],
  }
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
      if (names.includes(f.name.toLowerCase()) && f.values[0]) return f.values[0]
    }
    return null
  }
  return {
    name: get(['full_name', 'first_name', 'name']),
    phone: get(['phone_number', 'phone']),
    email: get(['email']),
  }
}
