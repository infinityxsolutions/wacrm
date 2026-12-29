import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPrices } from './store'

const base = { id: '1', name: 'Implant', details: '', max_price_minor: 3_500_000, min_price_minor: 1_500_000, active: true }

function db(...results: { data: unknown; error: { code: string } | null }[]) {
  const select = vi.fn()
  const q = { select, eq: () => q, order: () => q, limit: async () => results.shift() }
  select.mockReturnValue(q)
  return { client: { from: () => q } as unknown as SupabaseClient, select }
}

describe('loadPrices', () => {
  it('asks the offer price and keeps the list price as the regular one', async () => {
    const { client } = db({ data: [{ ...base, offer_price_minor: 1_599_900, starts_from: true }], error: null })
    expect(await loadPrices(client, 'a')).toEqual({
      bands: [{ name: 'Implant', maxMinor: 1_599_900, minMinor: 1_500_000, listMinor: 3_500_000 }],
      listing: [{ name: 'Implant', details: '', maxMinor: 3_500_000, offerMinor: 1_599_900, startsFrom: true }],
    })
  })
  it('still loads prices, with their minimums, before migration 120 is applied', async () => {
    const { client, select } = db({ data: null, error: { code: '42703' } }, { data: [base], error: null })
    const r = await loadPrices(client, 'a')
    expect(select).toHaveBeenCalledTimes(2)
    expect(r.bands).toEqual([{ name: 'Implant', maxMinor: 3_500_000, minMinor: 1_500_000 }])
  })
  it('returns nothing on any other error', async () => {
    const { client, select } = db({ data: null, error: { code: 'XX000' } })
    expect(await loadPrices(client, 'a')).toEqual({ bands: [], listing: [] })
    expect(select).toHaveBeenCalledTimes(1)
  })
})
