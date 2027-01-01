import type { SupabaseClient } from '@supabase/supabase-js'
import { canReadAds, fetchAdAccountOf, fetchDailySpend, type AdAccount } from '@/lib/facebook-leads/graph'
import { loadAdsToken } from '@/lib/leads/campaigns'

export type SpendStatus = 'ok' | 'no_token' | 'no_permission' | 'no_ads' | 'failed'

export interface AdSpend {
  status: SpendStatus
  currency: string | null
  /** Shown to the owner, so a wrong ad account is easy to notice. */
  accounts: string[]
  days: { day: string; spend: number }[]
}

/** Only the ads behind the newest leads are looked up; they share very few ad accounts. */
const ADS_TO_CHECK = 8
const CACHE_MS = 15 * 60 * 1000
const cache = new Map<string, { at: number; value: AdSpend }>()

const none = (status: SpendStatus): AdSpend => ({ status, currency: null, accounts: [], days: [] })

/**
 * Daily spend of the ad accounts that bring this business its leads. The ad accounts are found
 * from the leads' own ads, never from everything the token can see: an agency's token sees the
 * ad accounts of all its clients. `db` is the service role, because members cannot read tokens.
 */
export async function loadAdSpend(db: SupabaseClient, accountId: string, since: string, until: string): Promise<AdSpend> {
  const key = `${accountId}:${since}:${until}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const value = await read(db, accountId, since, until)
  if (value.status === 'ok') {
    if (cache.size > 200) cache.clear()
    cache.set(key, { at: Date.now(), value })
  }
  return value
}

async function read(db: SupabaseClient, accountId: string, since: string, until: string): Promise<AdSpend> {
  const token = await loadAdsToken(db, accountId)
  if (!token) return none('no_token')
  if (!(await canReadAds(token))) return none('no_permission')

  const { data, error } = await db
    .from('contacts')
    .select('ad_id')
    .eq('account_id', accountId)
    .not('ad_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) throw error
  const ads = [...new Set(((data ?? []) as { ad_id: string }[]).map((r) => r.ad_id))].slice(0, ADS_TO_CHECK)
  if (ads.length === 0) return none('no_ads')

  // A deleted ad must not hide the others.
  const found = await Promise.all(ads.map((ad) => fetchAdAccountOf(ad, token).catch(() => null)))
  const accounts = new Map<string, AdAccount>()
  for (const a of found) if (a) accounts.set(a.id, a)
  const all = [...accounts.values()]
  if (all.length === 0) return none('failed')
  // Amounts in different currencies cannot be added up; the newest lead's currency wins.
  const currency = all[0]!.currency
  const same = all.filter((a) => a.currency === currency)
  try {
    const days = new Map<string, number>()
    for (const rows of await Promise.all(same.map((a) => fetchDailySpend(a.id, since, until, token)))) {
      for (const r of rows) days.set(r.day, (days.get(r.day) ?? 0) + r.spend)
    }
    return { status: 'ok', currency, accounts: same.map((a) => a.name), days: [...days].map(([day, spend]) => ({ day, spend })) }
  } catch (err) {
    console.error('[reports] ad spend failed:', err instanceof Error ? err.message : err)
    return none('failed')
  }
}
