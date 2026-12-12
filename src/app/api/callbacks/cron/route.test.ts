import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  run: vi.fn(async () => ({ examined: 2, noticed: 1, called: 1, deferred: 0, skipped: 0, failed: 0, busy: 0 })),
}))

vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/callbacks/deps', () => ({ buildRunDeps: () => ({}) }))
vi.mock('@/lib/callbacks/queue', () => ({ runDueCallbacks: mocks.run }))

import { GET } from './route'

const req = (secret?: string) => new Request('https://x.test/api/callbacks/cron', { headers: secret ? { 'x-cron-secret': secret } : {} })

beforeEach(() => {
  process.env.NURTURE_CRON_SECRET = 'cron-secret-value'
  mocks.run.mockClear()
})
afterEach(() => {
  delete process.env.NURTURE_CRON_SECRET
})

describe('GET /api/callbacks/cron', () => {
  it('is off until a secret is configured', async () => {
    delete process.env.NURTURE_CRON_SECRET
    expect((await GET(req('anything'))).status).toBe(503)
    expect(mocks.run).not.toHaveBeenCalled()
  })
  it('rejects a missing or wrong secret', async () => {
    expect((await GET(req())).status).toBe(401)
    expect((await GET(req('cron-secret-valuX'))).status).toBe(401)
    expect((await GET(req('short'))).status).toBe(401)
    expect(mocks.run).not.toHaveBeenCalled()
  })
  it('runs the due call-backs for the right secret and returns the counts', async () => {
    const res = await GET(req('cron-secret-value'))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, examined: 2, noticed: 1, called: 1 })
    expect(mocks.run).toHaveBeenCalledTimes(1)
  })
})
