import { describe, expect, it } from 'vitest'
import { emptyNicheForm, nicheFromAnswers, nicheToAnswers } from './niche-form'
import { buildPackSetup } from './registry'
import { retailPack } from './packs/retail'

describe('niche form', () => {
  it('round-trips through the answers the API saves', () => {
    const form = {
      ...emptyNicheForm(),
      businessName: 'Style Hub',
      city: 'Hyderabad',
      address: 'Road 5',
      openingHours: '10-9',
      languages: 'English, Telugu',
      paymentMethods: 'UPI, Cash',
      offerings: [
        { name: 'Kurtis', price: 'from ₹499', note: '' },
        { name: '  ', price: '₹1', note: '' },
      ],
      extras: { delivery: 'City wide' },
    }
    const answers = nicheToAnswers(form)
    expect(answers.offerings).toHaveLength(1)
    expect(answers.languages).toEqual(['English', 'Telugu'])
    const built = buildPackSetup('retail', answers)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const back = nicheFromAnswers(retailPack, built.value.answers as Record<string, unknown>)
    expect(back.businessName).toBe('Style Hub')
    expect(back.languages).toBe('English, Telugu')
    expect(back.offerings[0]).toEqual({ name: 'Kurtis', price: 'from ₹499', note: '' })
    expect(back.extras).toEqual({ delivery: 'City wide' })
  })

  it('survives empty or malformed saved answers', () => {
    const f = nicheFromAnswers(retailPack, { offerings: 'nope', extras: 5, languages: 'x', tone: 'premium' })
    expect(f.offerings).toHaveLength(1)
    expect(f.languages).toBe('English')
    expect(f.tone).toBe('premium')
    expect(f.extras).toEqual({})
  })
})
