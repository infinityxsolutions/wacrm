import { describe, expect, it } from 'vitest'
import {
  listSwitchable,
  switchAccount,
  SwitchDeniedError,
  type SwitchStore,
  type SwitchUser,
} from './switch-account'

function makeStore() {
  const accounts = [
    { id: 'a-grow', name: 'GrowthXAi', ownerUserId: 'u-me' },
    { id: 'a-gloss', name: 'Gloss Garage', ownerUserId: 'u-gloss' },
    { id: 'a-other', name: 'Other Co', ownerUserId: 'u-other' },
  ]
  const profiles = new Map<string, { accountId: string; role: string }>([
    ['u-me', { accountId: 'a-grow', role: 'owner' }],
    ['u-gloss', { accountId: 'a-gloss', role: 'owner' }],
    ['u-other', { accountId: 'a-other', role: 'owner' }],
  ])
  const audits: unknown[] = []
  const store: SwitchStore = {
    async currentAccountId(u) {
      return profiles.get(u)?.accountId ?? null
    },
    async ownedAccounts(u) {
      return accounts.filter((a) => a.ownerUserId === u).map(({ id, name }) => ({ id, name }))
    },
    async allAccounts(limit) {
      return accounts.slice(0, limit).map(({ id, name }) => ({ id, name }))
    },
    async account(id) {
      return accounts.find((a) => a.id === id) ?? null
    },
    async setActiveAccount(u, accountId, role) {
      profiles.set(u, { accountId, role })
    },
    async audit(e) {
      audits.push(e)
    },
  }
  return { store, profiles, audits, accounts }
}

const me: SwitchUser = { id: 'u-me', email: 'Owner@Example.com', isPlatformAdmin: false }
const admin: SwitchUser = { ...me, isPlatformAdmin: true }

describe('switchAccount', () => {
  it('lets a person switch to an account they own, as its owner', async () => {
    const { store, profiles, accounts } = makeStore()
    accounts.push({ id: 'a-second', name: 'Second Biz', ownerUserId: 'u-me' })
    const r = await switchAccount(store, me, 'a-second')
    expect(r).toEqual({ accountId: 'a-second', role: 'owner', changed: true })
    expect(profiles.get('u-me')).toEqual({ accountId: 'a-second', role: 'owner' })
  })

  it('refuses an account the person does not own', async () => {
    const { store, profiles } = makeStore()
    await expect(switchAccount(store, me, 'a-gloss')).rejects.toBeInstanceOf(SwitchDeniedError)
    expect(profiles.get('u-me')?.accountId).toBe('a-grow')
  })

  it('refuses an account that does not exist, without revealing why', async () => {
    const { store } = makeStore()
    await expect(switchAccount(store, admin, 'nope')).rejects.toBeInstanceOf(SwitchDeniedError)
    await expect(switchAccount(store, me, 'nope')).rejects.toBeInstanceOf(SwitchDeniedError)
  })

  it('lets a platform admin join any account as an admin, and writes an audit entry', async () => {
    const { store, profiles, audits } = makeStore()
    const r = await switchAccount(store, admin, 'a-gloss')
    expect(r).toEqual({ accountId: 'a-gloss', role: 'admin', changed: true })
    expect(profiles.get('u-me')).toEqual({ accountId: 'a-gloss', role: 'admin' })
    expect(audits).toEqual([{ actorEmail: 'owner@example.com', accountId: 'a-gloss', details: { from: 'a-grow', role: 'admin' } }])
  })

  it('returns a platform admin to their own account as owner, with no audit entry', async () => {
    const { store, profiles, audits } = makeStore()
    await switchAccount(store, admin, 'a-gloss')
    audits.length = 0
    const r = await switchAccount(store, admin, 'a-grow')
    expect(r.role).toBe('owner')
    expect(profiles.get('u-me')).toEqual({ accountId: 'a-grow', role: 'owner' })
    expect(audits).toHaveLength(0)
  })

  it('does nothing when already in that account', async () => {
    const { store, audits } = makeStore()
    const r = await switchAccount(store, admin, 'a-grow')
    expect(r.changed).toBe(false)
    expect(audits).toHaveLength(0)
  })

  it('loses the way back once ownership is transferred away', async () => {
    const { store, accounts } = makeStore()
    accounts.push({ id: 'a-second', name: 'Second Biz', ownerUserId: 'u-me' })
    await switchAccount(store, me, 'a-second')
    accounts.find((a) => a.id === 'a-second')!.ownerUserId = 'u-new'
    await expect(switchAccount(store, me, 'a-grow')).resolves.toMatchObject({ role: 'owner' })
    await expect(switchAccount(store, me, 'a-second')).rejects.toBeInstanceOf(SwitchDeniedError)
  })
})

describe('listSwitchable', () => {
  it('shows an ordinary person only the accounts they own', async () => {
    const { store } = makeStore()
    const list = await listSwitchable(store, me)
    expect(list.map((a) => a.id)).toEqual(['a-grow'])
    expect(list[0]).toMatchObject({ access: 'owner', current: true })
  })

  it('shows a platform admin every account, current first, owned ones marked as owner', async () => {
    const { store } = makeStore()
    const list = await listSwitchable(store, admin)
    expect(list.map((a) => a.id).sort()).toEqual(['a-gloss', 'a-grow', 'a-other'])
    expect(list.find((a) => a.id === 'a-gloss')?.access).toBe('platform')
    expect(list.find((a) => a.id === 'a-grow')?.access).toBe('owner')
    expect(list[0]?.current).toBe(true)
  })
})
