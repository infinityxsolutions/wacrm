import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/account', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/account')>()),
  requireRole: vi.fn(async () => ({ accountId: 'A' })),
}))
vi.mock('@/lib/facebook-leads/config', () => ({ supabaseAdmin: vi.fn() }))
vi.mock('@/lib/facebook-leads/graph', async (orig) => ({
  ...(await orig<typeof import('@/lib/facebook-leads/graph')>()),
  verifyPageAccessToken: vi.fn(async () => ({ name: 'Page' })),
  resolvePageAccessToken: vi.fn(async () => null),
  subscribePageWebhooks: vi.fn(async () => ({ ok: true, fields: ['leadgen'] })),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: (s: string) => `enc-${s}`, decrypt: (s: string) => s }))

import { POST } from './route'
import { supabaseAdmin } from '@/lib/facebook-leads/config'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'

const save = (pageId: string) =>
  POST(new Request('https://x.test/api/facebook-leads/config', { method: 'POST', body: JSON.stringify({ pageId, pageAccessToken: 'tok' }) }))

describe('saving the Facebook Page', () => {
  it('refuses a Page another workspace already uses, so its leads go to one place', async () => {
    const f = fakeDb({ facebook_leads_config: [{ account_id: 'B', page_id: '123', is_active: true }] })
    vi.mocked(supabaseAdmin).mockReturnValue(f.db as never)
    const res = await save('123')
    expect(res.status).toBe(409)
    expect(f.tables.facebook_leads_config).toHaveLength(1)
  })

  it('saves and re-saves the Page for its own workspace', async () => {
    const f = fakeDb({ facebook_leads_config: [{ account_id: 'A', page_id: '123', is_active: true }] })
    vi.mocked(supabaseAdmin).mockReturnValue(f.db as never)
    const res = await save('123')
    expect(res.status).toBe(200)
    expect(f.tables.facebook_leads_config![0]).toMatchObject({ account_id: 'A', page_access_token_encrypted: 'enc-tok' })
  })
})
