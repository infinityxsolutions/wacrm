import { beforeEach, describe, expect, it, vi } from 'vitest'

// Meta calls only this one URL for every Page event, so it must route
// Messenger messages as well as leads and comments.
vi.mock('@/lib/whatsapp/webhook-signature', () => ({
  verifyMetaWebhookSignature: vi.fn(() => true),
  verifyTokenMatches: vi.fn(() => true),
}))
vi.mock('@/lib/facebook-messenger/inbound', () => ({ handleMessagingEvents: vi.fn(async () => {}) }))
vi.mock('@/lib/facebook-comments/handle', () => ({ handleFeedChange: vi.fn(async () => {}) }))
vi.mock('@/lib/facebook-leads/config', () => ({ findAccountByPageId: vi.fn(async () => null), supabaseAdmin: vi.fn() }))
vi.mock('@/lib/facebook-leads/graph', () => ({ fetchLead: vi.fn(), extractContactFields: vi.fn() }))
vi.mock('@/lib/contacts/dedupe', () => ({ findExistingContact: vi.fn(), isUniqueViolation: vi.fn() }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: vi.fn() }))
vi.mock('@/lib/callbacks/new-lead', () => ({ onNewLead: vi.fn() }))

import { POST } from './route'
import { handleMessagingEvents } from '@/lib/facebook-messenger/inbound'
import { handleFeedChange } from '@/lib/facebook-comments/handle'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import { findAccountByPageId, supabaseAdmin } from '@/lib/facebook-leads/config'
import { extractContactFields, fetchLead } from '@/lib/facebook-leads/graph'
import { findExistingContact } from '@/lib/contacts/dedupe'
import { onNewLead } from '@/lib/callbacks/new-lead'
import { fakeDb } from '@/lib/instagram/fake-db.test-util'

const post = (body: unknown) =>
  POST(
    new Request('https://x.test/api/facebook-leads/webhook', {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=x' },
      body: JSON.stringify(body),
    }),
  )

describe('Page webhook (leads, comments and Messenger)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('hands Messenger messages to the shared handler', async () => {
    const messaging = [{ sender: { id: 'U1' }, recipient: { id: 'P1' }, timestamp: 1, message: { mid: 'm1', text: 'Hi' } }]
    const res = await post({ object: 'page', entry: [{ id: 'P1', time: 1, messaging }] })
    expect(res.status).toBe(200)
    expect(handleMessagingEvents).toHaveBeenCalledWith('P1', messaging, 'facebook-leads/webhook')
  })

  it('still handles comments, and an entry without changes does not crash', async () => {
    const res = await post({ entry: [{ id: 'P1', changes: [{ field: 'feed', value: { item: 'comment' } }] }, { id: 'P2' }] })
    expect(res.status).toBe(200)
    expect(handleFeedChange).toHaveBeenCalledWith('P1', { item: 'comment' })
  })

  it('rejects an unsigned request before handling anything', async () => {
    vi.mocked(verifyMetaWebhookSignature).mockReturnValueOnce(false)
    const res = await post({ entry: [{ id: 'P1', messaging: [] }] })
    expect(res.status).toBe(401)
    expect(handleMessagingEvents).not.toHaveBeenCalled()
  })

  it('takes the service from the ad name, tells the welcome message and saves the ad on the contact', async () => {
    const f = fakeDb({ contacts: [{ id: 'c1', account_id: 'A', created_at: '2020-01-01T00:00:00Z' }], facebook_leads: [], facebook_leads_config: [] })
    vi.mocked(supabaseAdmin).mockReturnValue(f.db as never)
    vi.mocked(findAccountByPageId).mockResolvedValueOnce({ accountId: 'A', pageAccessToken: 't' } as never)
    vi.mocked(extractContactFields).mockReturnValueOnce({ name: 'Ravi', phone: '+919876543210', email: null } as never)
    vi.mocked(findExistingContact).mockResolvedValueOnce({ id: 'c1' } as never)
    vi.mocked(fetchLead).mockResolvedValueOnce({
      id: 'L1', formId: 'F1', adId: 'AD1', campaignId: null, campaignName: null, adsetName: null,
      adName: 'DENTIX | service: Dental implants | Form 01', platform: 'ig', createdTime: null,
      fieldData: [{ name: 'when_would_you_like_to_visit?', values: ['this_week'] }],
    })
    await post({ entry: [{ id: 'P1', changes: [{ field: 'leadgen', value: { leadgen_id: 'L1', page_id: 'P1' } }] }] })
    expect(onNewLead).toHaveBeenCalledWith(expect.anything(), { accountId: 'A', contactId: 'c1', source: 'facebook_lead_ad', service: 'Dental implants' })
    expect(f.tables.contacts![0]).toMatchObject({ ad_id: 'AD1', ad_headline: 'Dental implants' })
  })
})
