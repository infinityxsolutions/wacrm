import { pickServiceFromFields } from '@/lib/first-touch/first-touch'

export type CaptureChannel = 'website' | 'google'

/** A lead from either source, in the one shape the ingest step works with. */
export interface CaptureLead {
  channel: CaptureChannel
  /** Google's lead id; null for the website, which has no id to deduplicate on. */
  externalId: string | null
  name: string | null
  phoneRaw: string | null
  email: string | null
  /** Campaign to group results by: the UTM campaign (or source) or the Google campaign. */
  campaign: string | null
  /** The service the person asked about, when the form said. */
  service: string | null
  details: Record<string, unknown>
  isTest: boolean
}

const str = (v: unknown, max: number): string | null => {
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v)
  if (typeof v !== 'string') return null
  const t = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim()
  return t ? t.slice(0, max) : null
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const email = (v: unknown): string | null => {
  const s = str(v, 254)
  return s && EMAIL.test(s) ? s.toLowerCase() : null
}

const first = (o: Record<string, unknown>, keys: string[], max: number): string | null => {
  for (const k of keys) {
    const v = str(o[k], max)
    if (v) return v
  }
  return null
}

export type WebsiteInput = { ok: true; lead: CaptureLead; honeypot: boolean } | { ok: false }

/**
 * Reads the fields a website form posts. Field names are forgiving (name or full_name,
 * phone or mobile) because the form belongs to the business's own site. A lead needs a
 * phone number or an email; anything else is rejected. A filled-in `hp` field is the
 * hidden trap bots fall into: it is reported so the caller can drop the lead quietly.
 */
export function parseWebsiteLead(input: unknown): WebsiteInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false }
  const o = input as Record<string, unknown>

  const given = first(o, ['first_name', 'firstname'], 60)
  const family = first(o, ['last_name', 'lastname'], 60)
  const name = first(o, ['name', 'full_name', 'fullname'], 100) ?? ([given, family].filter(Boolean).join(' ') || null)
  const phoneRaw = first(o, ['phone', 'phone_number', 'mobile', 'whatsapp', 'tel'], 40)
  const mail = email(o.email)
  if (!phoneRaw && !mail) return { ok: false }

  const utm = {
    source: first(o, ['utm_source'], 100),
    medium: first(o, ['utm_medium'], 100),
    campaign: first(o, ['utm_campaign'], 200),
    term: first(o, ['utm_term'], 200),
    content: first(o, ['utm_content'], 200),
  }
  const service = first(o, ['service', 'interest', 'interested_in', 'package'], 60)
  const message = first(o, ['message', 'notes', 'comments', 'enquiry', 'inquiry'], 1000)
  const details: Record<string, unknown> = {}
  const put = (k: string, v: string | null) => {
    if (v) details[k] = v
  }
  put('message', message)
  put('service', service)
  put('page_url', first(o, ['page_url', 'url', 'page'], 500))
  put('referrer', first(o, ['referrer'], 500))
  put('utm_source', utm.source)
  put('utm_medium', utm.medium)
  put('utm_campaign', utm.campaign)
  put('utm_term', utm.term)
  put('utm_content', utm.content)

  return {
    ok: true,
    honeypot: str(o.hp, 100) !== null,
    lead: {
      channel: 'website',
      externalId: null,
      name,
      phoneRaw,
      email: mail,
      campaign: utm.campaign ?? utm.source,
      service,
      details,
      isTest: false,
    },
  }
}

export type GoogleInput = { ok: true; lead: CaptureLead; googleKey: string | null } | { ok: false }

interface GoogleColumn {
  column_id?: unknown
  column_name?: unknown
  string_value?: unknown
}

/**
 * Reads the payload Google Ads sends to a lead form webhook: lead_id, campaign and form
 * ids, a `google_key` to authenticate it, and `user_column_data` with the answers. Google
 * names the standard columns (FULL_NAME, EMAIL, PHONE_NUMBER) and passes custom questions
 * with their own id and label.
 */
export function parseGoogleLead(input: unknown): GoogleInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false }
  const o = input as Record<string, unknown>
  const externalId = str(o.lead_id, 200)
  if (!externalId) return { ok: false }

  const columns = Array.isArray(o.user_column_data) ? (o.user_column_data as GoogleColumn[]).slice(0, 50) : []
  const standard = new Map<string, string>()
  const fieldData: { name: string; values: string[] }[] = []
  for (const c of columns) {
    if (typeof c !== 'object' || c === null) continue
    const id = str(c.column_id, 100)
    const value = str(c.string_value, 1000)
    if (!id || !value) continue
    const key = id.toUpperCase()
    if (!standard.has(key)) standard.set(key, value)
    fieldData.push({ name: str(c.column_name, 100) ?? id, values: [value] })
  }

  const given = standard.get('FIRST_NAME')
  const family = standard.get('LAST_NAME')
  const name = standard.get('FULL_NAME') ?? ([given, family].filter(Boolean).join(' ') || null)
  const phoneRaw = standard.get('PHONE_NUMBER') ?? standard.get('WORK_PHONE') ?? null
  const mail = email(standard.get('EMAIL') ?? standard.get('WORK_EMAIL'))

  const campaignId = str(o.campaign_id, 100)
  const details: Record<string, unknown> = {}
  const put = (k: string, v: string | null) => {
    if (v) details[k] = v
  }
  put('form_id', str(o.form_id, 100))
  put('campaign_id', campaignId)
  put('adgroup_id', str(o.adgroup_id, 100))
  put('creative_id', str(o.creative_id, 100))
  put('gclid', str(o.gcl_id, 300))
  put('api_version', str(o.api_version, 20))
  details.answers = fieldData.slice(0, 30)

  return {
    ok: true,
    googleKey: typeof o.google_key === 'string' ? o.google_key : null,
    lead: {
      channel: 'google',
      externalId,
      name: name ? name.slice(0, 100) : null,
      phoneRaw,
      email: mail,
      campaign: campaignId ? `Google campaign ${campaignId}` : null,
      service: pickServiceFromFields(fieldData),
      details,
      isTest: o.is_test === true,
    },
  }
}

/** One allowed website origin, as a browser sends it: scheme, host and optional port, no path. */
export function normalizeOrigin(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw.trim()
  if (!t || t.length > 200) return null
  try {
    const u = new URL(t)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username || u.password) return null
    if (u.pathname !== '/' || u.search || u.hash) return null
    return u.origin.toLowerCase()
  } catch {
    return null
  }
}

/** Decides whether a browser's Origin may post: any when none are configured, otherwise only listed ones. */
export function originAllowed(origin: string | null, allowed: readonly string[]): boolean {
  if (allowed.length === 0 || origin === null) return true
  const o = normalizeOrigin(origin)
  return o !== null && allowed.includes(o)
}

export interface CaptureSettingsPatch {
  enabled?: boolean
  allowedOrigins?: string[]
  defaultCountryCode?: string
  rotate?: 'public' | 'google'
}

export type SettingsInput = { ok: true; value: CaptureSettingsPatch } | { ok: false }

/** Validates the settings form. Limits mirror the database CHECK constraints. */
export function parseCaptureSettings(input: unknown): SettingsInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false }
  const o = input as Record<string, unknown>
  const value: CaptureSettingsPatch = {}

  if (o.enabled !== undefined) {
    if (typeof o.enabled !== 'boolean') return { ok: false }
    value.enabled = o.enabled
  }
  if (o.allowedOrigins !== undefined) {
    if (!Array.isArray(o.allowedOrigins) || o.allowedOrigins.length > 10) return { ok: false }
    const origins: string[] = []
    for (const raw of o.allowedOrigins) {
      const origin = normalizeOrigin(raw)
      if (!origin) return { ok: false }
      if (!origins.includes(origin)) origins.push(origin)
    }
    value.allowedOrigins = origins
  }
  if (o.defaultCountryCode !== undefined) {
    const cc = typeof o.defaultCountryCode === 'string' ? o.defaultCountryCode.trim().replace(/^\+/, '') : ''
    if (!/^[1-9][0-9]{0,2}$/.test(cc)) return { ok: false }
    value.defaultCountryCode = cc
  }
  if (o.rotate !== undefined) {
    if (o.rotate !== 'public' && o.rotate !== 'google') return { ok: false }
    value.rotate = o.rotate
  }
  return { ok: true, value }
}
