import type { SupabaseClient } from '@supabase/supabase-js'
import type { PriceBand, PriceListing } from './negotiate'

export interface PriceItemRow {
  id: string
  name: string
  details: string
  max_price_minor: number
  min_price_minor: number
  /** Added in migration 120. */
  offer_price_minor?: number | null
  starts_from?: boolean
  active: boolean
}

const BASE_COLUMNS = 'id, name, details, max_price_minor, min_price_minor, active'
export const PRICE_COLUMNS = `${BASE_COLUMNS}, offer_price_minor, starts_from`

/** Postgres: undefined_column. */
const UNDEFINED_COLUMN = '42703'

export interface LoadedPrices {
  bands: PriceBand[]
  listing: PriceListing[]
}

/**
 * The account's active price items for AI use. Call with the service-role
 * client only: RLS hides these rows from everyone but account admins.
 */
export async function loadPrices(db: SupabaseClient, accountId: string): Promise<LoadedPrices> {
  const read = (columns: string) =>
    db
      .from('price_items')
      .select(columns)
      .eq('account_id', accountId)
      .eq('active', true)
      .order('name', { ascending: true })
      .limit(200)
  let { data, error } = await read(PRICE_COLUMNS)
  // Code deploys before migration 120 is pushed. Without this the AI would lose
  // its whole price list, and the minimum-price check with it, in between.
  if (error?.code === UNDEFINED_COLUMN) ({ data, error } = await read(BASE_COLUMNS))
  if (error || !data) return { bands: [], listing: [] }
  const rows = data as unknown as PriceItemRow[]
  return {
    bands: rows.map((r) => {
      const list = Number(r.max_price_minor)
      const band: PriceBand = { name: r.name, maxMinor: list, minMinor: Number(r.min_price_minor) }
      return r.offer_price_minor == null ? band : { ...band, maxMinor: Number(r.offer_price_minor), listMinor: list }
    }),
    listing: rows.map((r) => ({
      name: r.name,
      details: r.details,
      maxMinor: Number(r.max_price_minor),
      offerMinor: r.offer_price_minor == null ? null : Number(r.offer_price_minor),
      startsFrom: r.starts_from === true,
    })),
  }
}
