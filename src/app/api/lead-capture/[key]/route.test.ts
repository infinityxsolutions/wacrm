import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  config: null as null | { accountId: string; enabled: boolean; publicKey: string; googleKey: string; allowedOrigins: string[]; defaultCountryCode: string },
  ingest: vi.fn(async () => ({ status: 'created', contactId: 'c1' })),
  rate: vi.fn(() => ({ success: true, remaining: 1, reset: 0, limit: 10 })),
}))

vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/lead-capture/store', () => ({ loadConfigByPublicKey: vi.fn(async () => mocks.config) }))
vi.mock('@/lib/lead-capture/ingest', () => ({ ingestLead: mocks.ingest }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn() }))
vi.mock('@/lib/first-touch/deps', () => ({ buildFirstTouchDeps: vi.fn() }))
vi.mock('@/lib/first-touch/first-touch', () => ({ sendFirstTouch: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: mocks.rate, getClientIp: () => '1.2.3.4' }))

import { OPTIONS, POST } from './route'

const KEY = 'pubkey-pubkey-pubkey-1'
const ctx = { params: Promise.resolve({ key: KEY }) }
const config = (over = {}) => ({ accountId: 'acc-1', enabled: true, publicKey: KEY, googleKey: 'g'.repeat(32), allowedOrigins: [], defaultCountryCode: '91', ...over })
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://x.test/api/lead-capture/${KEY}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })

beforeEach(() => {
  mocks.config = config()
  mocks.ingest.mockClear()
  mocks.rate.mockReturnValue({ success: true, remaining: 1, reset: 0, limit: 10 })
})

describe('POST /api/lead-capture/[key]', () => {
  it('saves a lead for the account that owns the key', async () => {
    const res = await POST(post({ name: 'Asha', phone: '9876543210', utm_campaign: 'festival' }), ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(mocks.ingest).toHaveBeenCalledTimes(1)
    const [deps, lead] = mocks.ingest.mock.calls[0] as unknown as [{ accountId: string; defaultCountryCode: string }, { channel: string; campaign: string }]
    expect(deps).toMatchObject({ accountId: 'acc-1', defaultCountryCode: '91' })
    expect(lead).toMatchObject({ channel: 'website', campaign: 'festival' })
  })

  it('does not reveal whether a key exists or is switched off', async () => {
    mocks.config = null
    expect((await POST(post({ phone: '9876543210' }), ctx)).status).toBe(404)
    mocks.config = config({ enabled: false })
    expect((await POST(post({ phone: '9876543210' }), ctx)).status).toBe(404)
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('refuses a browser post from a site that is not on the allowed list', async () => {
    mocks.config = config({ allowedOrigins: ['https://mystudio.test'] })
    const bad = await POST(post({ phone: '9876543210' }, { origin: 'https://evil.test' }), ctx)
    expect(bad.status).toBe(403)
    expect(mocks.ingest).not.toHaveBeenCalled()
    const good = await POST(post({ phone: '9876543210' }, { origin: 'https://mystudio.test' }), ctx)
    expect(good.status).toBe(200)
    expect(good.headers.get('access-control-allow-origin')).toBe('https://mystudio.test')
  })

  it('answers a bot that fills the hidden field with ok, and saves nothing', async () => {
    const res = await POST(post({ phone: '9876543210', hp: 'http://spam.test' }), ctx)
    expect(res.status).toBe(200)
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('rejects a post with neither phone nor email, and one that is not JSON', async () => {
    expect((await POST(post({ name: 'No details' }), ctx)).status).toBe(400)
    const broken = new Request(`https://x.test/api/lead-capture/${KEY}`, { method: 'POST', body: '{nope', headers: { 'content-type': 'application/json' } })
    expect((await POST(broken, ctx)).status).toBe(400)
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('stops a flood with 429', async () => {
    mocks.rate.mockReturnValue({ success: false, remaining: 0, reset: 0, limit: 10 })
    expect((await POST(post({ phone: '9876543210' }), ctx)).status).toBe(429)
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('reports a server error instead of a false ok when the first write fails', async () => {
    mocks.ingest.mockRejectedValueOnce(new Error('db down'))
    expect((await POST(post({ phone: '9876543210' }), ctx)).status).toBe(500)
  })
})

describe('OPTIONS /api/lead-capture/[key]', () => {
  const preflight = (origin: string) => new Request(`https://x.test/api/lead-capture/${KEY}`, { method: 'OPTIONS', headers: { origin } })

  it('answers the browser preflight for an allowed site', async () => {
    mocks.config = config({ allowedOrigins: ['https://mystudio.test'] })
    const res = await OPTIONS(preflight('https://mystudio.test'), ctx)
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-methods')).toContain('POST')
    expect((await OPTIONS(preflight('https://evil.test'), ctx)).status).toBe(403)
  })

  it('is 404 for an unknown or switched-off key', async () => {
    mocks.config = null
    expect((await OPTIONS(preflight('https://mystudio.test'), ctx)).status).toBe(404)
  })
})
