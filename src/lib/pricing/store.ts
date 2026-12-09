import type { SupabaseClient } from '@supabase/supabase-js'
import type { PriceBand } from './negotiate'

export interface PriceItemRow {
  id: string
  name: string
  details: string
  max_price_minor: number
  min_price_minor: number
  active: boolean
}

export const PRICE_COLUMNS = 'id, name, details, max_price_minor, min_price_minor, active'

export interface LoadedPrices {
  bands: PriceBand[]
  listing: { name: string; details: string; maxMinor: number }[]
}

/**
 * The account's active price items for AI use. Call with the service-role
 * client only: RLS hides these rows from everyone but account admins.
 */
export async function loadPrices(db: SupabaseClient, accountId: string): Promise<LoadedPrices> {
  const { data, error } = await db
    .from('price_items')
    .select(PRICE_COLUMNS)
    .eq('account_id', accountId)
    .eq('active', true)
    .order('name', { ascending: true })
    .limit(200)
  if (error || !data) return { bands: [], listing: [] }
  const rows = data as PriceItemRow[]
  return {
    bands: rows.map((r) => ({ name: r.name, maxMinor: Number(r.max_price_minor), minMinor: Number(r.min_price_minor) })),
    listing: rows.map((r) => ({ name: r.name, details: r.details, maxMinor: Number(r.max_price_minor) })),
  }
}
