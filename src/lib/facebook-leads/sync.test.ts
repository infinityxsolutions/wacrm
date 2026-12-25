import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => (s === 'bad' ? (() => { throw new Error('x') })() : `plain-${s}`) }))

import { cronSinceMs, syncDuePages, syncPageLeads, FIRST_SYNC_LOOKBACK_MS, SYNC_OVERLAP_MS, type SyncDeps } from './sync'
import type { FetchedLead } from './graph'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'

const lead = (id: string): FetchedLead => ({
  id, formId: 'F', adId: null, campaignId: null, campaignName: null, adsetName: null, adName: null,
  platform: null, createdTime: null, fieldData: [],
})

const deps = (over: Partial<SyncDeps> = {}): SyncDeps => ({
  listLeadForms: vi.fn(async () => [{ id: 'F1', name: 'PPF', status: 'ACTIVE' }, { id: 'F2', name: 'Old', status: 'ARCHIVED' }]),
  listFormLeads: vi.fn(async (formId: string) => (formId === 'F1' ? [lead('L1'), lead('L2')] : [lead('L3')])),
  ingestLead: vi.fn(async (_db, i) => (i.leadgenId === 'L2' ? 'duplicate' : 'added')),
  ...over,
})

describe('syncPageLeads', () => {
  const { db } = fakeDb()
  const page = { accountId: 'A', pageId: 'P', pageAccessToken: 'tok' }

  it('reads every form and saves the leads it does not have, passing the full lead', async () => {
    const d = deps()
    const r = await syncPageLeads(db, page, 1_700_000_000_000, d)
    expect(r).toEqual({ forms: 2, seen: 3, added: 2, failed: 0, error: null })
    expect(d.listFormLeads).toHaveBeenCalledWith('F1', 'tok', 1_700_000_000)
    expect(d.ingestLead).toHaveBeenCalledWith(db, expect.objectContaining({ accountId: 'A', leadgenId: 'L1', pageId: 'P', lead: expect.objectContaining({ id: 'L1' }) }))
  })

  it('reports why when the forms cannot be read (expired token, app removed)', async () => {
    const r = await syncPageLeads(db, page, 0, deps({ listLeadForms: vi.fn(async () => { throw new Error('Session has expired') }) }))
    expect(r.error).toContain('Session has expired')
    expect(r.forms).toBe(0)
  })

  it('carries on past one form it cannot read', async () => {
    const d = deps({ listFormLeads: vi.fn(async (f: string) => { if (f === 'F1') throw new Error('nope'); return [lead('L3')] }) })
    const r = await syncPageLeads(db, page, 0, d)
    expect(r.added).toBe(1)
    expect(r.error).toContain('PPF: nope')
  })
})

describe('cronSinceMs', () => {
  const now = Date.parse('2026-12-25T12:00:00Z')
  it('looks back two days the first time, then since the last run with overlap', () => {
    expect(cronSinceMs(null, now)).toBe(now - FIRST_SYNC_LOOKBACK_MS)
    expect(cronSinceMs('2026-12-25T11:00:00Z', now)).toBe(Date.parse('2026-12-25T11:00:00Z') - SYNC_OVERLAP_MS)
    expect(cronSinceMs('2025-01-01T00:00:00Z', now)).toBe(now - 90 * 24 * 60 * 60 * 1000)
  })
})

describe('syncDuePages', () => {
  const now = new Date('2026-12-25T12:00:00Z')
  it('checks only Pages due, and records each run', async () => {
    const f = fakeDb({
      facebook_leads_config: [
        { account_id: 'A', page_id: 'P1', page_access_token_encrypted: 'e1', is_active: true, last_synced_at: null },
        { account_id: 'B', page_id: 'P2', page_access_token_encrypted: 'e2', is_active: true, last_synced_at: '2026-12-25T11:50:00Z' },
        { account_id: 'C', page_id: 'P3', page_access_token_encrypted: 'e3', is_active: false, last_synced_at: null },
        { account_id: 'D', page_id: 'P4', page_access_token_encrypted: 'bad', is_active: true, last_synced_at: null },
      ],
    })
    const d = deps()
    const r = await syncDuePages(f.db, now, d)
    expect(r).toEqual({ pages: 1, added: 2, failed: 0 })
    expect(d.listLeadForms).toHaveBeenCalledWith('P1', 'plain-e1')
    const rows = f.tables.facebook_leads_config!
    expect(rows[0]).toMatchObject({ last_synced_at: now.toISOString(), last_sync_error: null })
    expect(rows[1]!.last_synced_at).toBe('2026-12-25T11:50:00Z')
    expect(rows[3]).toMatchObject({ last_sync_error: expect.stringContaining('could not be read') })
  })
})
