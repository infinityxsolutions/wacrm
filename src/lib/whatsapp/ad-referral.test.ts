import { describe, expect, it } from 'vitest'
import { adSourceFromReferral, describeAdLead } from './ad-referral'

const at = '2026-12-24T06:00:00.000Z'

describe('adSourceFromReferral', () => {
  it('keeps the ad, its headline and the click id', () => {
    expect(adSourceFromReferral({ source_type: 'ad', source_id: '1202', headline: ' Implants\nfrom ', ctwa_clid: 'abc' }, at)).toEqual({
      ad_id: '1202',
      ad_headline: 'Implants from',
      ad_click_id: 'abc',
      ad_clicked_at: at,
    })
  })
  it('ignores messages with no referral, organic posts and a missing ad id', () => {
    expect(adSourceFromReferral(undefined, at)).toBeNull()
    expect(adSourceFromReferral({ source_type: 'post', source_id: '1' }, at)).toBeNull()
    expect(adSourceFromReferral({ source_type: 'ad' }, at)).toBeNull()
  })
})

describe('describeAdLead', () => {
  it('names the ad for a click-to-WhatsApp lead', () => {
    expect(describeAdLead({ ad_id: '1', ad_headline: 'Implants' })).toContain('"Implants"')
  })
  it('covers lead-form contacts', () => {
    expect(describeAdLead({ source: 'facebook_lead_ad' })).toContain('ad form')
  })
  it('says nothing for everyone else', () => {
    expect(describeAdLead({ source: 'whatsapp' })).toBe('')
    expect(describeAdLead(null)).toBe('')
  })
})
