import { describe, expect, it } from 'vitest'
import { formQuestions, pickLeadTags } from './auto-tag'

const names = ['Ad lead', 'Laser root canal treatment', 'Root canal treatment', 'Laser treatments', 'Gap closure', 'Smile Club card', 'Smile design', 'Dental implants', 'Implant lead', 'Emergency / pain']
const tags = names.map((name) => ({ id: name, name }))

describe('pickLeadTags', () => {
  it('reads the offer from the form question, even when Meta sent no ad', () => {
    const q = formQuestions([
      { name: 'full_name' },
      { name: 'can_you_visit_our_clinic_near_suchitra_circle,_kompally?' },
      { name: 'laser_root_canal_starts_from_₹5,999*._crown_is_extra._does_this_work_for_you?' },
      { name: 'inbox_url' },
    ])
    expect(pickLeadTags(tags, [q])).toEqual(['Ad lead', 'Laser root canal treatment'])
    expect(pickLeadTags(tags, ['smile_club_card:_₹999/year_for_2_adults'])).toEqual(['Ad lead', 'Smile Club card'])
  })

  it('lets the form decide over the ad headline', () => {
    expect(pickLeadTags(tags, ['gap_closure_starts_from_₹1,599*', 'Smile Design from ₹1,599* in Kompally'])).toEqual(['Ad lead', 'Gap closure'])
  })

  it('falls back to the next text, then to the ad lead tag alone', () => {
    expect(pickLeadTags(tags, ['Family Dental Card at ₹999/Year*', 'I saw your ad for the Smile Club card.'])).toEqual(['Ad lead', 'Smile Club card'])
    expect(pickLeadTags(tags, [null, 'Hi'])).toEqual(['Ad lead'])
  })

  it('matches whole words only and ignores tags that describe a lead, not a service', () => {
    const t = [{ id: 'hot', name: 'Hot lead' }, { id: 'ppf', name: 'PPF Lead' }, { id: 'imp', name: 'Implant lead' }]
    expect(pickLeadTags(t, ['A hot deal'])).toEqual([])
    expect(pickLeadTags(t, ['Dental implants'])).toEqual([])
    expect(pickLeadTags(t, ['Premium PPF Starting at ₹49,999'])).toEqual(['ppf'])
  })
})
