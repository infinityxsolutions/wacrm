import type { SupabaseClient } from '@supabase/supabase-js'
import { reportWindow } from '@/lib/analytics/funnel'

export const LEAD_CHANNELS = [
  'whatsapp_ad',
  'facebook_lead_ad',
  'whatsapp',
  'instagram',
  'facebook_messenger',
  'website',
  'google_lead_form',
  'unknown',
] as const

export const LEADS_PAGE_SIZE = 50

export type LeadStage = 'new' | 'qualified' | 'booked' | 'won'

export interface Lead {
  /** A contact, or a chat with someone who has not become a contact yet. */
  kind: 'contact' | 'instagram' | 'messenger'
  id: string
  conversation_id: string | null
  name: string | null
  phone: string | null
  channel: string
  campaign: string | null
  adset_name: string | null
  ad_name: string | null
  ad_id: string | null
  offer: string | null
  created_at: string
  last_message_at: string | null
  stage: LeadStage
  tags: { id: string; name: string; color: string }[]
}

export interface LeadGroup {
  channel: string
  campaign: string | null
  leads: number
  qualified: number
  booked: number
  won: number
  wonValue: number
}

export interface LeadFilters {
  days: number
  channel: string | null
  /** Null means any campaign; '' means leads whose campaign is not known. */
  campaign: string | null
  tagId: string | null
  search: string | null
  page: number
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function parseLeadFilters(p: URLSearchParams): LeadFilters {
  const int = (raw: string | null, fallback: number, max: number) => {
    const n = Number(raw ?? NaN)
    return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : fallback
  }
  const tag = p.get('tag')
  return {
    days: int(p.get('days'), 30, 365),
    channel: p.get('channel')?.slice(0, 60) || null,
    campaign: p.has('campaign') ? p.get('campaign')!.slice(0, 300) : null,
    tagId: tag && UUID.test(tag) ? tag : null,
    search: p.get('q')?.trim().slice(0, 100) || null,
    page: int(p.get('page'), 1, 10_000),
  }
}

/** Both read through the caller's own client, so row-level security limits them to their account. */
export async function listLeads(
  db: SupabaseClient,
  accountId: string,
  f: LeadFilters,
): Promise<{ leads: Lead[]; total: number }> {
  const { since, until } = reportWindow(f.days)
  const { data, error } = await db.rpc('lead_list', {
    p_account_id: accountId,
    p_since: since.toISOString(),
    p_until: until.toISOString(),
    p_channel: f.channel,
    p_campaign: f.campaign,
    p_tag_id: f.tagId,
    p_search: f.search,
    p_limit: LEADS_PAGE_SIZE,
    p_offset: (f.page - 1) * LEADS_PAGE_SIZE,
  })
  if (error) throw error
  const rows = (data ?? []) as (Lead & { total: number | string })[]
  return {
    leads: rows.map((row) => {
      const lead: Lead & { total?: unknown } = { ...row }
      delete lead.total
      return lead
    }),
    total: Number(rows[0]?.total ?? 0),
  }
}

export async function summarizeLeads(db: SupabaseClient, accountId: string, days: number): Promise<LeadGroup[]> {
  const { since, until } = reportWindow(days)
  return summarizeRange(db, accountId, since.toISOString(), until.toISOString())
}

/** The same counts for any period, `until` not included. */
export async function summarizeRange(db: SupabaseClient, accountId: string, since: string, until: string): Promise<LeadGroup[]> {
  const { data, error } = await db.rpc('lead_summary', { p_account_id: accountId, p_since: since, p_until: until })
  if (error) throw error
  return ((data ?? []) as (Omit<LeadGroup, 'wonValue'> & { won_value: number | string })[]).map((r) => ({
    channel: r.channel,
    campaign: r.campaign,
    leads: r.leads,
    qualified: r.qualified,
    booked: r.booked,
    won: r.won,
    wonValue: Number(r.won_value) || 0,
  }))
}
