import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'

const mocks = vi.hoisted(() => ({ role: 'admin' as 'admin' | 'viewer', db: null as unknown }))

vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(async (min: 'viewer' | 'admin') => {
    if (min === 'admin' && mocks.role !== 'admin') throw new Error('Forbidden')
    return { accountId: 'acc-1', userId: 'u1', supabase: mocks.db }
  }),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 403 }),
}))
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => mocks.db }))

import { GET, PUT } from './route'

const put = (body: unknown) => PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify(body) }))

describe('/api/ai-controls', () => {
  beforeEach(() => {
    mocks.role = 'admin'
    mocks.db = fakeDb().db
  })

  it('reports a running AI and an empty feed to a new account', async () => {
    const body = await (await GET()).json()
    expect(body.controls).toEqual({ paused: false, pausedAt: null, reason: '' })
    expect(body.feed).toEqual([])
  })

  it('lets an admin pause with a reason, then shows it in the feed', async () => {
    const res = await put({ paused: true, reason: 'checking prices' })
    expect(res.status).toBe(200)
    expect((await res.json()).controls).toMatchObject({ paused: true, reason: 'checking prices' })
    const body = await (await GET()).json()
    expect(body.controls.paused).toBe(true)
    expect(body.feed[0]).toMatchObject({ channel: 'system', kind: 'paused', detail: 'checking prices' })
  })

  it('resumes', async () => {
    await put({ paused: true, reason: 'x' })
    const res = await put({ paused: false })
    expect((await res.json()).controls).toEqual({ paused: false, pausedAt: null, reason: '' })
  })

  it('rejects a body that is not a pause request', async () => {
    expect((await put({ paused: 'yes' })).status).toBe(400)
    expect((await put(null)).status).toBe(400)
  })

  it('does not let a non-admin pause or resume, but lets them look', async () => {
    mocks.role = 'viewer'
    expect((await put({ paused: true })).status).toBe(403)
    expect((await GET()).status).toBe(200)
  })
})
