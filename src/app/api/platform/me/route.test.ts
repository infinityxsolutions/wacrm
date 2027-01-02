import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  email: 'boss@example.com' as string | null,
  account: { data: { parent_account_id: null } as { parent_account_id: string | null } | null, error: null as unknown },
  accountThrows: false,
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: state.email ? { email: state.email } : null } }) } }),
}))
vi.mock('@/lib/platform/admin', () => ({ isPlatformAdminEmail: (e?: string | null) => e === 'boss@example.com' }))
vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => {
    if (state.accountThrows) throw new Error('no account')
    return { accountId: 'acct', supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => state.account }) }) }) } }
  },
}))

import { GET } from './route'

const get = async () => (await GET()).json()

describe('GET /api/platform/me', () => {
  beforeEach(() => {
    state.email = 'boss@example.com'
    state.account = { data: { parent_account_id: null }, error: null }
    state.accountThrows = false
  })

  it('shows the Admin link to a platform admin in their own business', async () => {
    expect(await get()).toEqual({ isPlatformAdmin: true, showAdminLink: true })
  })

  it('hides the link inside a sub-account but still reports the person as a platform admin', async () => {
    state.account = { data: { parent_account_id: 'parent' }, error: null }
    expect(await get()).toEqual({ isPlatformAdmin: true, showAdminLink: false })
  })

  it('never shows it to anyone else, and does not look up a business for them', async () => {
    state.email = 'client@example.com'
    state.accountThrows = true
    expect(await get()).toEqual({ isPlatformAdmin: false, showAdminLink: false })
    state.email = null
    expect(await get()).toEqual({ isPlatformAdmin: false, showAdminLink: false })
  })

  it('keeps the link when the business cannot be read', async () => {
    state.accountThrows = true
    expect(await get()).toEqual({ isPlatformAdmin: true, showAdminLink: true })
    state.accountThrows = false
    state.account = { data: null, error: { code: '42703' } }
    expect(await get()).toEqual({ isPlatformAdmin: true, showAdminLink: true })
  })
})
