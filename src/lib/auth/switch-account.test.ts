import { describe, expect, it } from 'vitest'
import {
  listSwitchable,
  sessionIdFromToken,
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
  const sessions = new Map<string, { userId: string; accountId: string; role: string }>()
  const audits: unknown[] = []
  const store: SwitchStore = {
    async currentAccountId(u, sessionId) {
      const s = sessions.get(sessionId)
      return (s?.userId === u ? s.accountId : profiles.get(u)?.accountId) ?? null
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
    async setActiveAccount(u, sessionId, accountId, role) {
      sessions.set(sessionId, { userId: u, accountId, role })
    },
    async audit(e) {
      audits.push(e)
    },
  }
  return { store, profiles, sessions, audits, accounts }
}

const me: SwitchUser = { id: 'u-me', email: 'Owner@Example.com', isPlatformAdmin: false, sessionId: 's-one' }
const admin: SwitchUser = { ...me, isPlatformAdmin: true }

describe('switchAccount', () => {
  it('lets a person switch to an account they own, as its owner', async () => {
    const { store, sessions, accounts } = makeStore()
    accounts.push({ id: 'a-second', name: 'Second Biz', ownerUserId: 'u-me' })
    const r = await switchAccount(store, me, 'a-second')
    expect(r).toEqual({ accountId: 'a-second', role: 'owner', changed: true })
    expect(sessions.get('s-one')).toEqual({ userId: 'u-me', accountId: 'a-second', role: 'owner' })
  })

  it('refuses an account the person does not own', async () => {
    const { store, sessions } = makeStore()
    await expect(switchAccount(store, me, 'a-gloss')).rejects.toBeInstanceOf(SwitchDeniedError)
    expect(sessions.size).toBe(0)
  })

  it('refuses an account that does not exist, without revealing why', async () => {
    const { store } = makeStore()
    await expect(switchAccount(store, admin, 'nope')).rejects.toBeInstanceOf(SwitchDeniedError)
    await expect(switchAccount(store, me, 'nope')).rejects.toBeInstanceOf(SwitchDeniedError)
  })

  it('lets a platform admin join any account as an admin, and writes an audit entry', async () => {
    const { store, sessions, audits } = makeStore()
    const r = await switchAccount(store, admin, 'a-gloss')
    expect(r).toEqual({ accountId: 'a-gloss', role: 'admin', changed: true })
    expect(sessions.get('s-one')).toEqual({ userId: 'u-me', accountId: 'a-gloss', role: 'admin' })
    expect(audits).toEqual([{ actorEmail: 'owner@example.com', accountId: 'a-gloss', details: { from: 'a-grow', role: 'admin' } }])
  })

  it('returns a platform admin to their own account as owner, with no audit entry', async () => {
    const { store, sessions, audits } = makeStore()
    await switchAccount(store, admin, 'a-gloss')
    audits.length = 0
    const r = await switchAccount(store, admin, 'a-grow')
    expect(r.role).toBe('owner')
    expect(sessions.get('s-one')).toEqual({ userId: 'u-me', accountId: 'a-grow', role: 'owner' })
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

describe('two browsers on one login', () => {
  const laptop: SwitchUser = { ...admin, sessionId: 's-laptop' }
  const phone: SwitchUser = { ...admin, sessionId: 's-phone' }

  it('keeps each browser in the business it chose', async () => {
    const { store, profiles } = makeStore()
    await switchAccount(store, laptop, 'a-gloss')
    await switchAccount(store, phone, 'a-other')
    expect((await listSwitchable(store, laptop)).find((a) => a.current)?.id).toBe('a-gloss')
    expect((await listSwitchable(store, phone)).find((a) => a.current)?.id).toBe('a-other')
    expect(profiles.get('u-me')?.accountId).toBe('a-grow')
  })

  it('leaves a browser that never switched in the home account', async () => {
    const { store } = makeStore()
    await switchAccount(store, laptop, 'a-gloss')
    expect((await listSwitchable(store, phone)).find((a) => a.current)?.id).toBe('a-grow')
  })
})

describe('sessionIdFromToken', () => {
  const sid = '11111111-1111-4111-8111-111111111111'
  const token = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

  it('reads the session of the verified user', () => {
    expect(sessionIdFromToken(token({ sub: 'u-me', session_id: sid }), 'u-me')).toBe(sid)
  })

  it('refuses anything else', () => {
    expect(sessionIdFromToken(token({ sub: 'u-other', session_id: sid }), 'u-me')).toBeNull()
    expect(sessionIdFromToken(token({ sub: 'u-me' }), 'u-me')).toBeNull()
    expect(sessionIdFromToken(token({ sub: 'u-me', session_id: 'x' }), 'u-me')).toBeNull()
    expect(sessionIdFromToken('garbage', 'u-me')).toBeNull()
    expect(sessionIdFromToken(undefined, 'u-me')).toBeNull()
  })
})
