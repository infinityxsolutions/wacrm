import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { applyPatch, loadConfigByPublicKey, toConfig } from './store'

const row = { account_id: 'a1', enabled: true, public_key: 'pubkey-pubkey-pubkey-1', google_key: 'googlekey-googlekey-googlekey-1', allowed_origins: ['https://a.test'], default_country_code: '91' }

describe('applyPatch', () => {
  it('creates both keys on the first save, off by default, with the Indian country code', () => {
    const r = applyPatch('a1', null, {})
    expect(r).toMatchObject({ account_id: 'a1', enabled: false, allowed_origins: [], default_country_code: '91' })
    expect(r.public_key).toMatch(/^[A-Za-z0-9_-]{24}$/)
    expect(r.google_key).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('keeps both keys when only a setting changes', () => {
    const existing = toConfig(row)
    const r = applyPatch('a1', existing, { enabled: false, defaultCountryCode: '1' })
    expect(r).toMatchObject({ enabled: false, public_key: row.public_key, google_key: row.google_key, default_country_code: '1', allowed_origins: ['https://a.test'] })
  })

  it('rotates only the key asked for', () => {
    const existing = toConfig(row)
    const g = applyPatch('a1', existing, { rotate: 'google' })
    expect(g.google_key).not.toBe(row.google_key)
    expect(g.public_key).toBe(row.public_key)
    const p = applyPatch('a1', existing, { rotate: 'public' })
    expect(p.public_key).not.toBe(row.public_key)
    expect(p.google_key).toBe(row.google_key)
  })
})

describe('loadConfigByPublicKey', () => {
  const dbReturning = (result: { data: unknown; error: unknown }) => {
    const eq = vi.fn(() => ({ maybeSingle: async () => result }))
    return { db: { from: () => ({ select: () => ({ eq }) }) } as unknown as SupabaseClient, eq }
  }

  it('looks the key up and maps the row', async () => {
    const { db, eq } = dbReturning({ data: row, error: null })
    const cfg = await loadConfigByPublicKey(db, row.public_key)
    expect(eq).toHaveBeenCalledWith('public_key', row.public_key)
    expect(cfg).toMatchObject({ accountId: 'a1', enabled: true, publicKey: row.public_key, allowedOrigins: ['https://a.test'] })
  })

  it('does not query the database for a key that cannot be ours', async () => {
    const { db, eq } = dbReturning({ data: row, error: null })
    expect(await loadConfigByPublicKey(db, 'nope')).toBeNull()
    expect(eq).not.toHaveBeenCalled()
  })

  it('returns null for an unknown key and throws on a database error', async () => {
    expect(await loadConfigByPublicKey(dbReturning({ data: null, error: null }).db, row.public_key)).toBeNull()
    await expect(loadConfigByPublicKey(dbReturning({ data: null, error: new Error('down') }).db, row.public_key)).rejects.toThrow('down')
  })
})
