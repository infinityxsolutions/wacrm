import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/facebook-leads/graph', async (orig) => ({ ...(await orig<typeof import('./graph')>()), fetchLead: vi.fn() }))
vi.mock('@/lib/contacts/dedupe', async (orig) => ({ ...(await orig<typeof import('@/lib/contacts/dedupe')>()), findExistingContact: vi.fn(async () => null) }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn() }))
vi.mock('@/lib/callbacks/new-lead', () => ({ onNewLead: vi.fn() }))
vi.mock('@/lib/owner-alerts/send', () => ({ notifyOwners: vi.fn() }))
vi.mock('@/lib/pipeline/lead-deal', () => ({ openLeadDeal: vi.fn() }))

import { ingestLead, isLateLead } from './ingest'
import { fetchLead, type FetchedLead } from './graph'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { onNewLead } from '@/lib/callbacks/new-lead'
import { notifyOwners } from '@/lib/owner-alerts/send'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'

const lead = (over: Partial<FetchedLead> = {}): FetchedLead => ({
  id: 'L1', formId: 'F1', adId: null, campaignId: null, campaignName: null, adsetName: null, adName: null,
  platform: 'fb', createdTime: new Date().toISOString(),
  fieldData: [{ name: 'full_name', values: ['Ravi'] }, { name: 'phone_number', values: ['+919876543210'] }],
  ...over,
})
const seed = () => fakeDb(
  { facebook_leads: [], contacts: [], accounts: [{ id: 'A', owner_user_id: 'U' }], facebook_leads_config: [] },
  { facebook_leads: ['leadgen_id'] },
)
const input = { accountId: 'A', pageAccessToken: 't', leadgenId: 'L1', pageId: 'P1' }

describe('ingestLead', () => {
  beforeEach(() => vi.clearAllMocks())

  it('records a lead whose details Meta refused, instead of losing it', async () => {
    const f = seed()
    vi.mocked(fetchLead).mockRejectedValueOnce(new Error('Error validating access token: Session has expired'))
    expect(await ingestLead(f.db, input)).toBe('fetch_failed')
    expect(f.tables.facebook_leads).toHaveLength(1)
    expect(f.tables.facebook_leads![0]).toMatchObject({ account_id: 'A', leadgen_id: 'L1', fetch_error: expect.stringContaining('expired') })
    expect(f.tables.contacts).toHaveLength(0)
  })

  it('completes that lead later: contact, welcome and alerts, and clears the error', async () => {
    const f = seed()
    vi.mocked(fetchLead).mockRejectedValueOnce(new Error('expired'))
    await ingestLead(f.db, input)
    expect(await ingestLead(f.db, { ...input, lead: lead() })).toBe('added')
    expect(f.tables.facebook_leads).toHaveLength(1)
    expect(f.tables.facebook_leads![0]).toMatchObject({ fetch_error: null, form_id: 'F1' })
    expect(f.tables.contacts![0]).toMatchObject({ name: 'Ravi', phone: '+919876543210', source: 'facebook_lead_ad' })
    expect(runAutomationsForTrigger).toHaveBeenCalledOnce()
    expect(onNewLead).toHaveBeenCalledOnce()
  })

  it('skips a lead already saved in full, without asking Meta again', async () => {
    const f = seed()
    await ingestLead(f.db, { ...input, lead: lead() })
    vi.clearAllMocks()
    expect(await ingestLead(f.db, input)).toBe('duplicate')
    expect(fetchLead).not.toHaveBeenCalled()
    expect(onNewLead).not.toHaveBeenCalled()
  })

  it('a lead found days late gets a contact and an owner alert, but no message to the lead', async () => {
    const f = seed()
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
    expect(await ingestLead(f.db, { ...input, lead: lead({ createdTime: old }) })).toBe('added')
    expect(f.tables.contacts).toHaveLength(1)
    expect(notifyOwners).toHaveBeenCalledWith(expect.anything(), 'A', expect.objectContaining({ event: 'new_lead', source: 'facebook_lead_ad' }))
    expect(onNewLead).not.toHaveBeenCalled()
    expect(runAutomationsForTrigger).not.toHaveBeenCalled()
  })

  it('keeps a lead without a phone number in the lead list only', async () => {
    const f = seed()
    expect(await ingestLead(f.db, { ...input, lead: lead({ fieldData: [{ name: 'email', values: ['a@b.c'] }] }) })).toBe('added')
    expect(f.tables.contacts).toHaveLength(0)
    expect(f.tables.facebook_leads![0]).toMatchObject({ contact_id: null })
    expect(onNewLead).not.toHaveBeenCalled()
  })
})

describe('isLateLead', () => {
  const now = Date.parse('2026-12-25T12:00:00Z')
  it('is late only past a day, and never without a time', () => {
    expect(isLateLead('2026-12-25T00:00:00+0000', now)).toBe(false)
    expect(isLateLead('2026-12-24T11:00:00+0000', now)).toBe(true)
    expect(isLateLead(null, now)).toBe(false)
    expect(isLateLead('garbage', now)).toBe(false)
  })
})
