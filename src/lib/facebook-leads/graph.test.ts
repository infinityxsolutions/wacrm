import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractContactFields, fetchLead, GraphApiError, pageWebhookFields, resolvePageAccessToken, subscribePageWebhooks } from './graph'

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body })
const fail = (status: number, message: string) => ({ ok: false, status, json: async () => ({ error: { message } }) })

afterEach(() => vi.unstubAllGlobals())

describe('fetchLead', () => {
  it('asks for the campaign names and returns them with the form data', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      ok({
        id: 'L1',
        form_id: 'F1',
        ad_id: 'AD1',
        campaign_id: 'CMP1',
        campaign_name: '  Festival PP  ',
        adset_name: 'Delhi 25-45',
        ad_name: 'Ceramic reel',
        platform: 'fb',
        created_time: '2026-12-12T10:00:00+0000',
        field_data: [{ name: 'phone_number', values: ['+919800000001'] }],
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const lead = await fetchLead('L1', 'tok')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('campaign_name')
    expect(lead).toMatchObject({
      id: 'L1',
      formId: 'F1',
      adId: 'AD1',
      campaignId: 'CMP1',
      campaignName: 'Festival PP',
      adsetName: 'Delhi 25-45',
      adName: 'Ceramic reel',
      platform: 'fb',
    })
    expect(lead.fieldData).toHaveLength(1)
  })

  it('retries with the basic fields when the campaign fields are refused, so the lead is not lost', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(fail(403, '(#10) Application does not have permission'))
      .mockResolvedValueOnce(ok({ id: 'L2', form_id: 'F1', ad_id: 'AD9', field_data: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const lead = await fetchLead('L2', 'tok')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).not.toContain('campaign_name')
    expect(lead).toMatchObject({ id: 'L2', adId: 'AD9', campaignName: null, adsetName: null, adName: null, platform: null })
  })

  it('still fails when even the basic request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fail(400, 'Invalid token')))
    await expect(fetchLead('L3', 'bad')).rejects.toBeInstanceOf(GraphApiError)
  })

  it('caps very long names', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ id: 'L4', campaign_name: 'x'.repeat(500) })))
    const lead = await fetchLead('L4', 'tok')
    expect(lead.campaignName).toHaveLength(300)
  })
})

describe('pageWebhookFields', () => {
  it('always includes leadgen and adds fields for the features switched on', () => {
    expect(pageWebhookFields({ messengerEnabled: false, commentsAiEnabled: false })).toEqual(['leadgen'])
    expect(pageWebhookFields({ messengerEnabled: true, commentsAiEnabled: true })).toEqual([
      'leadgen',
      'messages',
      'messaging_postbacks',
      'feed',
    ])
  })
})

describe('subscribePageWebhooks', () => {
  it('posts the fields to the Page and reports success', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ success: true }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await subscribePageWebhooks('123', 'tok', ['leadgen', 'feed'])
    expect(r).toEqual({ ok: true, fields: ['leadgen', 'feed'] })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/123/subscribed_apps')
    expect(decodeURIComponent(url)).toContain('subscribed_fields=leadgen,feed')
    expect(init.method).toBe('POST')
  })

  it("returns Meta's error instead of throwing", async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fail(403, '(#200) Requires pages_manage_metadata permission')))
    const r = await subscribePageWebhooks('123', 'tok', ['leadgen'])
    expect(r).toEqual({ ok: false, fields: ['leadgen'], error: '(#200) Requires pages_manage_metadata permission' })
  })

  it('survives a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
    expect(await subscribePageWebhooks('123', 'tok', ['leadgen'])).toMatchObject({ ok: false, error: 'Could not reach Meta' })
  })
})

describe('resolvePageAccessToken', () => {
  it("returns the Page's own token for a system-user token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({ access_token: 'PAGE_TOKEN', id: '123' }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await resolvePageAccessToken('123', 'SYSTEM_TOKEN')).toBe('PAGE_TOKEN')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/123?fields=access_token')
  })

  it('returns null when Meta gives no Page token or refuses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(ok({ id: '123' })))
    expect(await resolvePageAccessToken('123', 'tok')).toBeNull()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fail(400, 'nope')))
    expect(await resolvePageAccessToken('123', 'tok')).toBeNull()
  })
})

describe('extractContactFields', () => {
  it('ignores fields Meta sends without values', () => {
    expect(
      extractContactFields([
        { name: 'inbox_url' },
        { name: 'email' },
        { name: 'full_name', values: ['Asha'] },
        { name: 'phone_number', values: ['+919800000001'] },
      ]),
    ).toEqual({ name: 'Asha', phone: '+919800000001', email: null })
  })
})
