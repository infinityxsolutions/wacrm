import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  buildFunnelReport,
  ceilingMinor,
  getAverageListPriceMinor,
  getFunnelReport,
  getLostLeads,
  parseDays,
  parseLimit,
  parseMinAgeHours,
  pct,
  reportWindow,
  toFunnelRow,
} from './funnel'

const row = (over: Partial<Parameters<typeof toFunnelRow>[0]> = {}) =>
  toFunnelRow({ source: 'facebook_lead_ad', campaign: 'Festival PP', leads: 10, qualified: 6, booked: 4, won: 2, won_value: '25000.00', open_value: 8000, ...over })

describe('number helpers', () => {
  it('computes percentages to one decimal and never divides by zero', () => {
    expect(pct(1, 3)).toBe(33.3)
    expect(pct(2, 3)).toBe(66.7)
    expect(pct(5, 0)).toBe(0)
  })

  it('clamps and defaults the query values', () => {
    expect(parseDays(undefined)).toBe(30)
    expect(parseDays('abc')).toBe(30)
    expect(parseDays('0')).toBe(1)
    expect(parseDays('7')).toBe(7)
    expect(parseDays('9999')).toBe(365)
    expect(parseDays('-5')).toBe(1)
    expect(parseMinAgeHours('')).toBe(48)
    expect(parseMinAgeHours('0')).toBe(0)
    expect(parseMinAgeHours('100000')).toBe(24 * 90)
    expect(parseLimit('1000')).toBe(200)
    expect(parseLimit('0')).toBe(1)
    expect(parseLimit(undefined)).toBe(50)
  })

  it('builds a window that ends just after now', () => {
    const now = new Date('2026-12-12T10:00:00Z')
    const { since, until } = reportWindow(7, now)
    expect(since.toISOString()).toBe('2026-12-05T10:00:00.000Z')
    expect(until.getTime() - now.getTime()).toBe(60_000)
  })
})

describe('toFunnelRow', () => {
  it('coerces numeric strings and fills blanks', () => {
    const r = toFunnelRow({ source: null, campaign: '  ', leads: '3', qualified: 2, booked: null, won: undefined, won_value: '1500.50', open_value: 'x' })
    expect(r).toEqual({ source: 'unknown', campaign: null, leads: 3, qualified: 2, booked: 0, won: 0, wonValue: 1500.5, openValue: 0 })
  })
})

describe('buildFunnelReport', () => {
  const since = new Date('2026-11-12T00:00:00Z')
  const until = new Date('2026-12-12T00:00:00Z')

  it('totals the rows, derives unconverted and the conversion rates', () => {
    const rep = buildFunnelReport([row(), row({ source: 'instagram', campaign: 'Story promo', leads: 5, qualified: 2, booked: 1, won: 0, won_value: 0, open_value: 0 })], 30, since, until)
    expect(rep.totals).toMatchObject({ leads: 15, qualified: 8, booked: 5, won: 2, unconverted: 10, wonValue: 25000, openValue: 8000 })
    expect(rep.rates).toEqual({ qualified: 53.3, booked: 33.3, won: 13.3, bookedOfQualified: 62.5, wonOfBooked: 40 })
  })

  it('groups by source across campaigns and keeps campaigns separate', () => {
    const rep = buildFunnelReport(
      [row({ campaign: 'A', leads: 4 }), row({ campaign: 'B', leads: 6 }), row({ source: 'whatsapp', campaign: null, leads: 2, qualified: 0, booked: 0, won: 0, won_value: 0 })],
      30,
      since,
      until,
    )
    expect(rep.bySource.map((g) => [g.source, g.leads])).toEqual([['facebook_lead_ad', 10], ['whatsapp', 2]])
    expect(rep.byCampaign.map((g) => [g.campaign, g.leads])).toEqual([['B', 6], ['A', 4], [null, 2]])
  })

  it('gives zeroes and no division errors for an empty window', () => {
    const rep = buildFunnelReport([], 7, since, until)
    expect(rep.totals).toMatchObject({ leads: 0, unconverted: 0 })
    expect(rep.rates).toEqual({ qualified: 0, booked: 0, won: 0, bookedOfQualified: 0, wonOfBooked: 0 })
    expect(rep.bySource).toEqual([])
  })

  it('never reports negative unconverted if the data is inconsistent', () => {
    const rep = buildFunnelReport([row({ leads: 2, booked: 5 })], 30, since, until)
    expect(rep.totals.unconverted).toBe(0)
  })
})

describe('database calls', () => {
  it('passes the window and account to funnel_report and shapes the rows', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ source: 'instagram', campaign: null, leads: 2, qualified: 1, booked: 0, won: 0, won_value: '0', open_value: '0' }], error: null })
    const now = new Date('2026-12-12T10:00:00Z')
    const rep = await getFunnelReport({ rpc } as unknown as SupabaseClient, 'acc-1', 7, now)
    expect(rpc).toHaveBeenCalledWith('funnel_report', {
      p_account_id: 'acc-1',
      p_since: '2026-12-05T10:00:00.000Z',
      p_until: '2026-12-12T10:01:00.000Z',
    })
    expect(rep.totals.leads).toBe(2)
    expect(rep.bySource[0]?.source).toBe('instagram')
  })

  it('surfaces a database error instead of an empty report', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: new Error('boom') })
    await expect(getFunnelReport({ rpc } as unknown as SupabaseClient, 'a', 30)).rejects.toThrow('boom')
    await expect(getLostLeads({ rpc } as unknown as SupabaseClient, 'a', { days: 30, minAgeHours: 48, limit: 10 })).rejects.toThrow('boom')
  })

  it('maps lost leads', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [{ contact_id: 'c1', name: 'Asha', phone: '919800000001', source: null, campaign: 'Festival PP', created_at: '2026-12-01T00:00:00Z', score: '70', qualification: 'qualified', deal_lost: true, opted_out: null, conversation_id: 'v1' }],
      error: null,
    })
    const out = await getLostLeads({ rpc } as unknown as SupabaseClient, 'a', { days: 30, minAgeHours: 48, limit: 10 }, new Date('2026-12-12T00:00:00Z'))
    expect(rpc).toHaveBeenCalledWith('lost_leads', expect.objectContaining({ p_account_id: 'a', p_min_age_hours: 48, p_limit: 10 }))
    expect(out).toEqual([{ contactId: 'c1', name: 'Asha', phone: '919800000001', source: 'unknown', campaign: 'Festival PP', createdAt: '2026-12-01T00:00:00Z', score: 70, qualification: 'qualified', dealLost: true, optedOut: false, conversationId: 'v1' }])
  })
})

describe('list price ceiling', () => {
  it('averages only the list prices, ignoring zero rows', async () => {
    const q = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [{ max_price_minor: 1_800_000 }, { max_price_minor: '600000' }, { max_price_minor: 0 }], error: null }) }
    const db = { from: vi.fn().mockReturnValue(q) } as unknown as SupabaseClient
    expect(await getAverageListPriceMinor(db, 'a')).toBe(1_200_000)
    expect(q.select).toHaveBeenCalledWith('max_price_minor')
  })

  it('is null with no price list, and the ceiling needs both numbers', async () => {
    const q = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: vi.fn().mockResolvedValue({ data: [], error: null }) }
    expect(await getAverageListPriceMinor({ from: () => q } as unknown as SupabaseClient, 'a')).toBeNull()
    expect(ceilingMinor(10, null)).toBeNull()
    expect(ceilingMinor(0, 1000)).toBeNull()
    expect(ceilingMinor(10, 1_200_000)).toBe(12_000_000)
  })
})
