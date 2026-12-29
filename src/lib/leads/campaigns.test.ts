import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s.replace('enc:', '') }))
vi.mock('@/lib/facebook-leads/graph', () => ({ fetchAdInfo: vi.fn(), fetchLead: vi.fn() }))

import { fetchAdInfo, fetchLead } from '@/lib/facebook-leads/graph'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'
import { clearCampaignOfOtherAd, resolveMissingCampaigns, saveContactCampaign } from './campaigns'

const NOW = new Date('2026-12-29T10:00:00Z')
const names = { campaignId: 'C1', campaignName: 'Gap closure Dec', adsetName: 'Kompally', adName: 'Video 1' }
const config = [{ account_id: 'A', ads_token_encrypted: 'enc:tok' }]

beforeEach(() => vi.resetAllMocks())

describe('resolveMissingCampaigns', () => {
  it('asks Meta once per ad and saves the names on everyone from it', async () => {
    const f = fakeDb({
      facebook_leads_config: config,
      contacts: [{ id: '1', account_id: 'A', ad_id: 'X' }, { id: '2', account_id: 'A', ad_id: 'X' }, { id: '3', account_id: 'B', ad_id: 'X' }],
    })
    vi.mocked(fetchAdInfo).mockResolvedValue(names)
    expect(await resolveMissingCampaigns(f.db as never, NOW)).toEqual({ ads: 1, forms: 0 })
    expect(fetchAdInfo).toHaveBeenCalledExactlyOnceWith('X', 'tok')
    expect(f.tables.contacts!.map((c) => c.campaign_name)).toEqual(['Gap closure Dec', 'Gap closure Dec', undefined])
  })

  it('uses the names another lead already has, without calling Meta', async () => {
    const f = fakeDb({
      facebook_leads_config: [],
      contacts: [{ id: '1', account_id: 'A', ad_id: 'X' }],
      facebook_leads: [{ id: 'f', account_id: 'A', ad_id: 'X', campaign_id: 'C1', campaign_name: 'Known', adset_name: null, ad_name: null }],
    })
    await resolveMissingCampaigns(f.db as never, NOW)
    expect(f.tables.contacts![0]).toMatchObject({ campaign_name: 'Known' })
    expect(fetchAdInfo).not.toHaveBeenCalled()
  })

  it('waits a day before asking again about an ad Meta would not name', async () => {
    const f = fakeDb({ facebook_leads_config: config, contacts: [{ id: '1', account_id: 'A', ad_id: 'X' }] })
    vi.mocked(fetchAdInfo).mockRejectedValue(new Error('no permission'))
    await resolveMissingCampaigns(f.db as never, NOW)
    await resolveMissingCampaigns(f.db as never, new Date(NOW.getTime() + 60_000))
    expect(fetchAdInfo).toHaveBeenCalledTimes(1)
    await resolveMissingCampaigns(f.db as never, new Date(NOW.getTime() + 25 * 3_600_000))
    expect(fetchAdInfo).toHaveBeenCalledTimes(2)
  })

  it('completes a form lead that came without its ad, and its contact', async () => {
    const f = fakeDb({
      facebook_leads_config: config,
      facebook_leads: [{ id: 'f', account_id: 'A', contact_id: '1', leadgen_id: 'L', form_id: 'F', ad_id: null }],
      contacts: [{ id: '1', account_id: 'A', ad_id: null }],
    })
    vi.mocked(fetchLead).mockResolvedValue({ adId: 'X', ...names } as never)
    expect(await resolveMissingCampaigns(f.db as never, NOW)).toEqual({ ads: 0, forms: 1 })
    expect(f.tables.facebook_leads![0]).toMatchObject({ ad_id: 'X', campaign_name: 'Gap closure Dec' })
    expect(f.tables.contacts![0]).toMatchObject({ ad_id: 'X', campaign_name: 'Gap closure Dec', lead_form_id: 'F' })
  })
})

describe('a contact who comes back', () => {
  const contact = { id: '1', ad_id: 'X', campaign_name: 'Old' }

  it('keeps the campaign when the new form lead has no ad', async () => {
    const f = fakeDb({ contacts: [contact] })
    await saveContactCampaign(f.db as never, '1', { adId: null, campaignId: null, campaignName: null, adsetName: null, adName: null, formId: 'F' })
    expect(f.tables.contacts![0]).toMatchObject({ campaign_name: 'Old', lead_form_id: 'F' })
  })

  it('drops it only when they come through a different ad', async () => {
    const f = fakeDb({ contacts: [contact] })
    await clearCampaignOfOtherAd(f.db as never, '1', 'X')
    expect(f.tables.contacts![0]!.campaign_name).toBe('Old')
    await clearCampaignOfOtherAd(f.db as never, '1', 'Y')
    expect(f.tables.contacts![0]!.campaign_name).toBeNull()
  })
})
