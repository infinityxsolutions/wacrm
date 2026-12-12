import { beforeEach, describe, expect, it, vi } from 'vitest'

const GOOGLE_KEY = 'g'.repeat(43)
const mocks = vi.hoisted(() => ({
  config: null as null | { accountId: string; enabled: boolean; publicKey: string; googleKey: string; allowedOrigins: string[]; defaultCountryCode: string },
  ingest: vi.fn(async () => ({ status: 'created', contactId: 'c1' })),
  rate: vi.fn(() => ({ success: true, remaining: 1, reset: 0, limit: 300 })),
}))

vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/lead-capture/store', () => ({ loadConfigByPublicKey: vi.fn(async () => mocks.config) }))
vi.mock('@/lib/lead-capture/ingest', () => ({ ingestLead: mocks.ingest }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn() }))
vi.mock('@/lib/first-touch/deps', () => ({ buildFirstTouchDeps: vi.fn() }))
vi.mock('@/lib/first-touch/first-touch', () => ({ sendFirstTouch: vi.fn(), pickServiceFromFields: () => null }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mocks.rate }))

import { POST } from './route'

const KEY = 'pubkey-pubkey-pubkey-1'
const ctx = { params: Promise.resolve({ key: KEY }) }
const payload = (over: Record<string, unknown> = {}) => ({
  lead_id: 'LEAD-1',
  campaign_id: 99,
  google_key: GOOGLE_KEY,
  user_column_data: [{ column_id: 'PHONE_NUMBER', string_value: '+919876543210' }],
  ...over,
})
const post = (body: unknown) =>
  new Request(`https://x.test/api/lead-capture/${KEY}/google`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  mocks.config = { accountId: 'acc-1', enabled: true, publicKey: KEY, googleKey: GOOGLE_KEY, allowedOrigins: [], defaultCountryCode: '91' }
  mocks.ingest.mockClear()
  mocks.rate.mockReturnValue({ success: true, remaining: 1, reset: 0, limit: 300 })
})

describe('POST /api/lead-capture/[key]/google', () => {
  it('accepts a lead that carries the right google_key', async () => {
    const res = await POST(post(payload()), ctx)
    expect(res.status).toBe(200)
    expect(mocks.ingest).toHaveBeenCalledTimes(1)
    const [deps, lead] = mocks.ingest.mock.calls[0] as unknown as [{ accountId: string }, { channel: string; externalId: string; campaign: string }]
    expect(deps.accountId).toBe('acc-1')
    expect(lead).toMatchObject({ channel: 'google', externalId: 'LEAD-1', campaign: 'Google campaign 99' })
  })

  it('refuses a wrong, missing or empty google_key with 401', async () => {
    for (const google_key of ['wrong', undefined, '', GOOGLE_KEY.slice(0, -1)]) {
      const res = await POST(post(payload({ google_key })), ctx)
      expect(res.status).toBe(401)
    }
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('is 404 for an unknown or switched-off key', async () => {
    mocks.config = null
    expect((await POST(post(payload()), ctx)).status).toBe(404)
    mocks.config = { accountId: 'a', enabled: false, publicKey: KEY, googleKey: GOOGLE_KEY, allowedOrigins: [], defaultCountryCode: '91' }
    expect((await POST(post(payload()), ctx)).status).toBe(404)
  })

  it('rejects a payload with no lead id', async () => {
    expect((await POST(post(payload({ lead_id: undefined })), ctx)).status).toBe(400)
  })

  it('returns a retryable 500, not a false ok, when the first write fails', async () => {
    mocks.ingest.mockRejectedValueOnce(new Error('db down'))
    expect((await POST(post(payload()), ctx)).status).toBe(500)
  })

  it('answers 200 for a retried lead and a test lead, so Google stops retrying', async () => {
    mocks.ingest.mockResolvedValueOnce({ status: 'duplicate', contactId: null as unknown as string })
    expect((await POST(post(payload()), ctx)).status).toBe(200)
    mocks.ingest.mockResolvedValueOnce({ status: 'test', contactId: null as unknown as string })
    expect((await POST(post(payload({ is_test: true })), ctx)).status).toBe(200)
  })

  it('stops a flood with 429', async () => {
    mocks.rate.mockReturnValue({ success: false, remaining: 0, reset: 0, limit: 300 })
    expect((await POST(post(payload()), ctx)).status).toBe(429)
  })
})
