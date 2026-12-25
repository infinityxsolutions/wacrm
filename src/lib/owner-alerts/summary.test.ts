import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const mocks = vi.hoisted(() => ({ send: vi.fn(async () => ({ sent: 1, failed: 0, skipped: 0 })) }))
vi.mock('./send', () => ({ sendOwnerAlert: mocks.send }))

import { runOwnerDailySummaries } from './summary'

type Row = Record<string, unknown>

function fakeDb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: ((r: Row) => boolean)[] = []
    let limitN: number | null = null
    let wantCount = false
    const run = () => {
      const matched = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)))
      return { data: limitN == null ? matched : matched.slice(0, limitN), count: wantCount ? matched.length : null, error: null }
    }
    const time = (v: unknown) => Date.parse(String(v))
    const b: Record<string, unknown> = {
      select: (_c?: string, opts?: { count?: string }) => ((wantCount = !!opts?.count), b),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      contains: (k: string, v: unknown[]) => (filters.push((r) => v.every((x) => ((r[k] as unknown[]) ?? []).includes(x))), b),
      gte: (k: string, v: unknown) => (filters.push((r) => r[k] != null && time(r[k]) >= time(v)), b),
      lte: (k: string, v: unknown) => (filters.push((r) => r[k] != null && time(r[k]) <= time(v)), b),
      order: () => b,
      limit: (n: number) => ((limitN = n), b),
      maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(run()).then(resolve),
    }
    return b
  }
  return { from } as unknown as SupabaseClient
}

// 22:00 IST on Dec 25 = 16:30 UTC; the local day began at 18:30 UTC on Dec 24.
const NOW = new Date('2026-12-25T16:30:00Z')

function tables(extra: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    owner_alert_recipients: [{ account_id: 'acc-1', enabled: true, events: ['daily_summary'] }],
    appointment_settings: [{ account_id: 'acc-1', timezone: 'Asia/Kolkata' }],
    owner_alert_log: [],
    contacts: [
      { account_id: 'acc-1', name: 'Manira', created_at: '2026-12-25T05:00:00Z' },
      { account_id: 'acc-1', name: 'Laxmi', created_at: '2026-12-25T06:00:00Z' },
      { account_id: 'acc-1', name: 'Yesterday', created_at: '2026-12-24T10:00:00Z' },
    ],
    conversations: [
      // New today, AI answered.
      { account_id: 'acc-1', created_at: '2026-12-25T05:00:00Z', last_inbound_at: '2026-12-25T05:00:00Z', last_reply_at: '2026-12-25T05:01:00Z' },
      // Older lead who replied today and is still waiting.
      { account_id: 'acc-1', created_at: '2026-12-20T05:00:00Z', last_inbound_at: '2026-12-25T09:00:00Z', last_reply_at: '2026-12-21T05:00:00Z' },
    ],
    appointments: [{ account_id: 'acc-1', created_at: '2026-12-25T07:00:00Z', status: 'booked' }],
    ...extra,
  }
}

beforeEach(() => mocks.send.mockClear())

describe('runOwnerDailySummaries', () => {
  it("sends the day's numbers at 9 PM local time", async () => {
    const db = fakeDb(tables())
    const out = await runOwnerDailySummaries({ db }, NOW)
    expect(out).toEqual({ checked: 1, sent: 1 })
    expect(mocks.send).toHaveBeenCalledWith({ db }, 'acc-1', {
      event: 'daily_summary',
      localDate: '2026-12-25',
      newLeads: 2,
      replied: 1,
      booked: 1,
      waiting: 1,
      newLeadNames: ['Manira', 'Laxmi'],
    })
  })

  it('waits until 9 PM', async () => {
    await runOwnerDailySummaries({ db: fakeDb(tables()) }, new Date('2026-12-25T15:00:00Z')) // 20:30 IST
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('sends once a day', async () => {
    const db = fakeDb(tables({ owner_alert_log: [{ account_id: 'acc-1', dedupe_key: 'daily_summary:2026-12-25' }] }))
    await runOwnerDailySummaries({ db }, NOW)
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('stays quiet on a day with nothing to report', async () => {
    const db = fakeDb(tables({ contacts: [], conversations: [], appointments: [] }))
    await runOwnerDailySummaries({ db }, NOW)
    expect(mocks.send).not.toHaveBeenCalled()
  })
})
