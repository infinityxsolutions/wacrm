import type { SupabaseClient } from '@supabase/supabase-js'

/** One (source, campaign) row as the `funnel_report` SQL function returns it. */
export interface FunnelRow {
  source: string
  campaign: string | null
  leads: number
  qualified: number
  booked: number
  won: number
  wonValue: number
  openValue: number
}

export interface FunnelTotals {
  leads: number
  qualified: number
  booked: number
  won: number
  /** Leads with no booking and no sale (leads minus booked, since booked includes won). */
  unconverted: number
  wonValue: number
  openValue: number
}

export interface FunnelRates {
  /** Each is a percentage of ALL leads, rounded to one decimal. */
  qualified: number
  booked: number
  won: number
  /** Step-to-step conversion: booked of qualified, won of booked. */
  bookedOfQualified: number
  wonOfBooked: number
}

export interface FunnelGroup extends FunnelTotals {
  key: string
  source: string
  campaign: string | null
  rates: FunnelRates
}

export interface FunnelReport {
  days: number
  since: string
  until: string
  totals: FunnelTotals
  rates: FunnelRates
  bySource: FunnelGroup[]
  byCampaign: FunnelGroup[]
}

export interface LostLead {
  contactId: string
  name: string | null
  phone: string
  source: string
  campaign: string | null
  createdAt: string
  score: number
  qualification: string
  dealLost: boolean
  optedOut: boolean
  /** The contact's most recent chat, so the page can open it. Null if they never had one. */
  conversationId: string | null
}

export const DEFAULT_DAYS = 30
export const MAX_DAYS = 365
export const DEFAULT_MIN_AGE_HOURS = 48
export const MAX_MIN_AGE_HOURS = 24 * 90
export const DEFAULT_LOST_LIMIT = 50

const DAY_MS = 86_400_000

/** Percentage of `n` in `d`, one decimal place; 0 when there is nothing to divide by. */
export function pct(n: number, d: number): number {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : 0
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(Math.max(Math.floor(n), min), max)
}

export function parseDays(raw: unknown): number {
  return clampInt(raw, DEFAULT_DAYS, 1, MAX_DAYS)
}
export function parseMinAgeHours(raw: unknown): number {
  return clampInt(raw, DEFAULT_MIN_AGE_HOURS, 0, MAX_MIN_AGE_HOURS)
}
export function parseLimit(raw: unknown): number {
  return clampInt(raw, DEFAULT_LOST_LIMIT, 1, 200)
}

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : 0
  return Number.isFinite(n) ? n : 0
}

interface RawFunnelRow {
  source: string | null
  campaign: string | null
  leads: unknown
  qualified: unknown
  booked: unknown
  won: unknown
  won_value: unknown
  open_value: unknown
}

export function toFunnelRow(r: RawFunnelRow): FunnelRow {
  return {
    source: r.source && r.source.trim() !== '' ? r.source : 'unknown',
    campaign: r.campaign && r.campaign.trim() !== '' ? r.campaign : null,
    leads: num(r.leads),
    qualified: num(r.qualified),
    booked: num(r.booked),
    won: num(r.won),
    wonValue: num(r.won_value),
    openValue: num(r.open_value),
  }
}

function emptyTotals(): FunnelTotals {
  return { leads: 0, qualified: 0, booked: 0, won: 0, unconverted: 0, wonValue: 0, openValue: 0 }
}

function addInto(t: FunnelTotals, r: FunnelRow): void {
  t.leads += r.leads
  t.qualified += r.qualified
  t.booked += r.booked
  t.won += r.won
  t.wonValue += r.wonValue
  t.openValue += r.openValue
}

function finish(t: FunnelTotals): FunnelTotals {
  return { ...t, unconverted: Math.max(t.leads - t.booked, 0) }
}

export function ratesFor(t: FunnelTotals): FunnelRates {
  return {
    qualified: pct(t.qualified, t.leads),
    booked: pct(t.booked, t.leads),
    won: pct(t.won, t.leads),
    bookedOfQualified: pct(t.booked, t.qualified),
    wonOfBooked: pct(t.won, t.booked),
  }
}

function group(rows: FunnelRow[], keyOf: (r: FunnelRow) => { key: string; source: string; campaign: string | null }): FunnelGroup[] {
  const map = new Map<string, { source: string; campaign: string | null; totals: FunnelTotals }>()
  for (const r of rows) {
    const { key, source, campaign } = keyOf(r)
    const g = map.get(key) ?? { source, campaign, totals: emptyTotals() }
    addInto(g.totals, r)
    map.set(key, g)
  }
  return [...map.entries()]
    .map(([key, g]) => {
      const totals = finish(g.totals)
      return { key, source: g.source, campaign: g.campaign, ...totals, rates: ratesFor(totals) }
    })
    .sort((a, b) => b.leads - a.leads || a.key.localeCompare(b.key))
}

/** Pure: turns the SQL rows into the report the page shows. */
export function buildFunnelReport(rows: FunnelRow[], days: number, since: Date, until: Date): FunnelReport {
  const totals = emptyTotals()
  for (const r of rows) addInto(totals, r)
  const done = finish(totals)
  return {
    days,
    since: since.toISOString(),
    until: until.toISOString(),
    totals: done,
    rates: ratesFor(done),
    bySource: group(rows, (r) => ({ key: r.source, source: r.source, campaign: null })),
    byCampaign: group(rows, (r) => ({ key: `${r.source}::${r.campaign ?? ''}`, source: r.source, campaign: r.campaign })),
  }
}

/** The report window: the last `days` days, ending a minute from now so a brand-new lead counts. */
export function reportWindow(days: number, now: Date = new Date()): { since: Date; until: Date } {
  return { since: new Date(now.getTime() - days * DAY_MS), until: new Date(now.getTime() + 60_000) }
}

/**
 * Runs on the caller's RLS client, so it can only count its own account's
 * rows whatever id is passed in.
 */
export async function getFunnelReport(
  db: SupabaseClient,
  accountId: string,
  days: number,
  now: Date = new Date(),
): Promise<FunnelReport> {
  const { since, until } = reportWindow(days, now)
  const { data, error } = await db.rpc('funnel_report', {
    p_account_id: accountId,
    p_since: since.toISOString(),
    p_until: until.toISOString(),
  })
  if (error) throw error
  const rows = ((data ?? []) as RawFunnelRow[]).map(toFunnelRow)
  return buildFunnelReport(rows, days, since, until)
}

interface RawLostLead {
  contact_id: string
  name: string | null
  phone: string
  source: string | null
  campaign: string | null
  created_at: string
  score: unknown
  qualification: string | null
  deal_lost: boolean | null
  opted_out: boolean | null
  conversation_id: string | null
}

export async function getLostLeads(
  db: SupabaseClient,
  accountId: string,
  opts: { days: number; minAgeHours: number; limit: number },
  now: Date = new Date(),
): Promise<LostLead[]> {
  const { since, until } = reportWindow(opts.days, now)
  const { data, error } = await db.rpc('lost_leads', {
    p_account_id: accountId,
    p_since: since.toISOString(),
    p_until: until.toISOString(),
    p_min_age_hours: opts.minAgeHours,
    p_limit: opts.limit,
  })
  if (error) throw error
  return ((data ?? []) as RawLostLead[]).map((r) => ({
    contactId: r.contact_id,
    name: r.name,
    phone: r.phone,
    source: r.source && r.source.trim() !== '' ? r.source : 'unknown',
    campaign: r.campaign && r.campaign.trim() !== '' ? r.campaign : null,
    createdAt: r.created_at,
    score: num(r.score),
    qualification: r.qualification ?? 'new',
    dealLost: r.deal_lost === true,
    optedOut: r.opted_out === true,
    conversationId: r.conversation_id ?? null,
  }))
}

/**
 * The most the unconverted leads could be worth if every one of them bought at
 * the average list price. An upper bound, not a forecast: it says what is on the
 * table, not what will be won. Null when there is no price list to average.
 */
export function ceilingMinor(unconverted: number, averageListPriceMinor: number | null): number | null {
  if (averageListPriceMinor === null || averageListPriceMinor <= 0 || unconverted <= 0) return null
  return Math.round(unconverted * averageListPriceMinor)
}

/** Average of the active services' list prices (the maximum, never the private minimum), in minor units. */
export async function getAverageListPriceMinor(db: SupabaseClient, accountId: string): Promise<number | null> {
  const { data, error } = await db
    .from('price_items')
    .select('max_price_minor')
    .eq('account_id', accountId)
    .eq('active', true)
    .limit(500)
  if (error) throw error
  const prices = ((data ?? []) as { max_price_minor: number | string }[]).map((r) => num(r.max_price_minor)).filter((n) => n > 0)
  if (prices.length === 0) return null
  return Math.round(prices.reduce((a, b) => a + b, 0) / prices.length)
}
