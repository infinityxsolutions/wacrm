import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  sub: false,
  inserted: 0,
  role: 'admin' as string,
}))

vi.mock('@/lib/auth/account', () => {
  class ForbiddenError extends Error {
    readonly status = 403 as const
  }
  const ctx = () => ({
    userId: 'u1',
    accountId: 'acct',
    role: state.role,
    supabase: {
      from: (table: string) => {
        if (table === 'accounts') return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { parent_account_id: state.sub ? 'parent' : null }, error: null }) }) }) }
        return {
          select: () => ({ eq: () => ({ order: async () => ({ data: [{ id: 'k1' }], error: null }) }) }),
          insert: () => ({ select: () => ({ single: async () => (state.inserted++, { data: { id: 'k2', name: 'n', key_prefix: 'p', scopes: [], created_at: 'x' }, error: null }) }) }),
        }
      },
    },
  })
  return {
    ForbiddenError,
    getCurrentAccount: async () => ctx(),
    requireRole: async () => ctx(),
    toErrorResponse: (err: unknown) =>
      err instanceof ForbiddenError
        ? Response.json({ error: err.message }, { status: err.status })
        : Response.json({ error: 'internal' }, { status: 500 }),
  }
})
vi.mock('@/lib/i18n/translate', () => ({ getT: () => (key: string) => key }))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: () => new Response('limited', { status: 429 }),
  RATE_LIMITS: { adminAction: {} },
}))

import { GET, POST } from './route'

const post = () => POST(new Request('https://x/api/account/api-keys', { method: 'POST', body: JSON.stringify({ name: 'CI', scopes: [] }) }))

describe('API keys are for the main account only', () => {
  beforeEach(() => {
    state.sub = false
    state.inserted = 0
  })

  it('lists and creates keys in the main account', async () => {
    expect((await GET()).status).toBe(200)
    const res = await post()
    expect([200, 201]).toContain(res.status)
    expect(state.inserted).toBe(1)
  })

  it('refuses to list keys in a sub-account', async () => {
    state.sub = true
    const res = await GET()
    expect(res.status).toBe(403)
    expect((await res.json()).error).toBe('mainAccountOnly')
  })

  it('refuses to create a key in a sub-account, and creates nothing', async () => {
    state.sub = true
    const res = await post()
    expect(res.status).toBe(403)
    expect(state.inserted).toBe(0)
  })
})
