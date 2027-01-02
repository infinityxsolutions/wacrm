import { beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { __resetMainAccountCacheForTests, assertMainAccount, isSubAccount, isSubAccountCached, MainAccountOnlyError } from './main-account'

function db(result: { data: unknown; error: unknown }, calls: string[] = []): SupabaseClient {
  return {
    from: (table: string) => {
      calls.push(table)
      return { select: () => ({ eq: () => ({ maybeSingle: async () => result }) }) }
    },
  } as unknown as SupabaseClient
}

beforeEach(() => __resetMainAccountCacheForTests())

describe('isSubAccount', () => {
  it('is true when the business has a parent, false when it has none or is missing', async () => {
    expect(await isSubAccount(db({ data: { parent_account_id: 'p' }, error: null }), 'a')).toBe(true)
    expect(await isSubAccount(db({ data: { parent_account_id: null }, error: null }), 'a')).toBe(false)
    expect(await isSubAccount(db({ data: null, error: null }), 'a')).toBe(false)
  })
  it('is false before migration 112 (no such column) but throws on any other error', async () => {
    expect(await isSubAccount(db({ data: null, error: { code: '42703' } }), 'a')).toBe(false)
    await expect(isSubAccount(db({ data: null, error: { code: '08006', message: 'down' } }), 'a')).rejects.toBeTruthy()
  })
})

describe('assertMainAccount', () => {
  it('throws a 403 for a sub-account and passes for a main account', async () => {
    const err = await assertMainAccount(db({ data: { parent_account_id: 'p' }, error: null }), 'a').catch((e) => e)
    expect(err).toBeInstanceOf(MainAccountOnlyError)
    expect(err.status).toBe(403)
    await expect(assertMainAccount(db({ data: { parent_account_id: null }, error: null }), 'a')).resolves.toBeUndefined()
  })
})

describe('isSubAccountCached', () => {
  it('asks the database once per minute per business, not on every call', async () => {
    const calls: string[] = []
    const d = db({ data: { parent_account_id: 'p' }, error: null }, calls)
    expect(await isSubAccountCached(d, 'a', 1_000)).toBe(true)
    expect(await isSubAccountCached(d, 'a', 30_000)).toBe(true)
    expect(calls).toHaveLength(1)
    expect(await isSubAccountCached(d, 'a', 62_000)).toBe(true)
    expect(calls).toHaveLength(2)
    await isSubAccountCached(d, 'b', 62_000)
    expect(calls).toHaveLength(3)
  })
  it('does not remember a failure', async () => {
    const calls: string[] = []
    await expect(isSubAccountCached(db({ data: null, error: { code: 'XX000' } }, calls), 'a', 1_000)).rejects.toBeTruthy()
    expect(await isSubAccountCached(db({ data: { parent_account_id: null }, error: null }, calls), 'a', 2_000)).toBe(false)
    expect(calls).toHaveLength(2)
  })
})
