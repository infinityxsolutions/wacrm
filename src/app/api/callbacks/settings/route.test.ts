import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(async (): Promise<{ error: null | { message: string } }> => ({ error: null })),
  row: null as null | Record<string, unknown>,
  role: 'admin' as 'admin' | 'viewer',
}))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async () => {
    if (mocks.role !== 'admin') throw new Error('Forbidden')
    return {
      accountId: 'acc-1',
      supabase: {
        from: (table: string) => {
          const b: Record<string, unknown> = {}
          const chain = () => b
          Object.assign(b, {
            select: chain,
            eq: chain,
            order: chain,
            limit: () => (table === 'price_items' ? Promise.resolve({ data: [{ id: 'p1' }] }) : b),
            maybeSingle: async () => ({
              data: table === 'callback_settings' ? mocks.row : table === 'message_templates' ? { status: 'APPROVED' } : table === 'plivo_config' ? { plivo_phone_number: '+911', is_active: true } : null,
              error: null,
            }),
            upsert: mocks.upsert,
            then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res),
          })
          return b
        },
      },
    }
  }),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 403 }),
}))
vi.mock('@/lib/billing/entitlements', () => ({ getEntitlements: vi.fn(async () => ({})), assertWritable: vi.fn() }))
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: vi.fn(async () => ({ provider: 'x' })) }))

import { GET, PUT } from './route'

const valid = {
  enabled: true,
  timezone: 'Asia/Kolkata',
  hoursStartMin: 540,
  hoursEndMin: 1200,
  delayMinutes: 5,
  maxAttempts: 2,
  retryAfterMinutes: 180,
  noticeTemplate: 'callback_notice',
  noticeLanguage: 'en',
  sources: ['website'],
  businessName: 'Gloss Garage',
}
const put = (body: unknown) => new Request('https://x.test/api/callbacks/settings', { method: 'PUT', body: JSON.stringify(body) })

beforeEach(() => {
  mocks.upsert.mockClear()
  mocks.row = null
  mocks.role = 'admin'
})

describe('GET /api/callbacks/settings', () => {
  it('returns off-by-default settings, the readiness checks and the template text', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.settings).toMatchObject({ enabled: false, timezone: 'Asia/Kolkata', maxAttempts: 2 })
    expect(body.checks).toEqual({ templateStatus: 'APPROVED', voiceReady: true, aiReady: true, hasPrices: true })
    expect(body.noticeBody).toContain('{{1}}')
    expect(body.recent).toEqual([])
  })
  it('reads the saved row', async () => {
    mocks.row = { enabled: true, timezone: 'UTC', hours_start_min: 600, hours_end_min: 900, delay_minutes: 10, max_attempts: 3, retry_after_minutes: 60, notice_template: 'my_notice', notice_language: 'hi', sources: ['website', 'bogus'], business_name: 'X' }
    const body = await (await GET()).json()
    expect(body.settings).toMatchObject({ enabled: true, timezone: 'UTC', hoursStartMin: 600, noticeTemplate: 'my_notice', sources: ['website'] })
  })
  it('is for admins only', async () => {
    mocks.role = 'viewer'
    expect((await GET()).status).toBe(403)
  })
})

describe('PUT /api/callbacks/settings', () => {
  it('saves valid settings as database columns', async () => {
    const res = await PUT(put(valid))
    expect(res.status).toBe(200)
    expect(mocks.upsert).toHaveBeenCalledTimes(1)
    expect(mocks.upsert.mock.calls[0]).toEqual([
      expect.objectContaining({ account_id: 'acc-1', enabled: true, hours_start_min: 540, hours_end_min: 1200, notice_template: 'callback_notice', sources: ['website'], business_name: 'Gloss Garage' }),
      { onConflict: 'account_id' },
    ])
  })
  it('rejects bad input without saving', async () => {
    for (const bad of [{ ...valid, hoursStartMin: 1300 }, { ...valid, timezone: 'Mars/Base' }, { ...valid, maxAttempts: 9 }, null]) {
      const res = await PUT(put(bad))
      expect(res.status).toBe(400)
      expect((await res.json()).code).toBe('invalid')
    }
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
  it('is for admins only', async () => {
    mocks.role = 'viewer'
    expect((await PUT(put(valid))).status).toBe(403)
    expect(mocks.upsert).not.toHaveBeenCalled()
  })
})
