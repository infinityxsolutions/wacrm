import { describe, expect, it } from 'vitest'
import { validateTemplatePayload } from '@/lib/whatsapp/template-validators'
import { buildPackSetup, getNichePack, NICHE_PACKS, PACK_IDS } from './registry'
import { parseNicheAnswers } from './niche-pack'

const base = {
  businessName: '  Style Hub ',
  city: 'Hyderabad',
  address: 'Road 5, Kukatpally',
  openingHours: 'Mon–Sun 10am–9pm',
  contactPhone: '+91 90000 00000',
  languages: ['English', 'Telugu', 'English'],
  paymentMethods: ['UPI', 'Cash'],
  googleReviewLink: 'https://g.page/r/style/review',
  currentOffer: 'Flat 10% off this week',
  offerings: [
    { name: 'Cotton kurtis', price: 'from ₹499', note: 'Sizes S–XXL' },
    { name: 'Sarees', price: '' },
    { name: 'cotton KURTIS', price: '₹1' },
    { name: '', price: '₹5' },
  ],
  extras: { storeType: 'fashion boutique', delivery: 'Across Hyderabad', catalogueLink: '' },
}

describe('registry', () => {
  it('knows car detailing and every niche pack', () => {
    expect(PACK_IDS).toContain('car_detailing')
    expect(PACK_IDS).toContain('retail')
    expect(PACK_IDS).toContain('dental_clinic')
    expect(new Set(PACK_IDS).size).toBe(PACK_IDS.length)
  })

  it('rejects an unknown pack', () => {
    const r = buildPackSetup('astrology', base)
    expect(r.ok).toBe(false)
  })

  it('still builds car detailing', () => {
    const r = buildPackSetup('car_detailing', {
      businessName: 'Shine',
      city: 'X',
      address: 'Y',
      openingHours: '9-5',
      services: [{ id: 'foam_wash', prices: { sedan: 500 } }],
    })
    expect(r.ok).toBe(true)
  })
})

describe.each(NICHE_PACKS.map((p) => [p.id, p] as const))('%s pack', (id, pack) => {
  it('requires the basics and at least one offering', () => {
    const r = parseNicheAnswers(pack, {})
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.errors).toContain('Business name is required')
      expect(r.errors.some((e) => e.includes(pack.offeringsLabel))).toBe(true)
    }
  })

  it('normalises answers and drops blank or duplicate offerings', () => {
    const r = parseNicheAnswers(pack, base)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.businessName).toBe('Style Hub')
    expect(r.value.languages).toEqual(['English', 'Telugu'])
    expect(r.value.offerings.map((o) => o.name)).toEqual(['Cotton kurtis', 'Sarees'])
    // Only this pack's own extra fields are kept, and blanks are dropped.
    const keys = new Set(pack.extraFields.map((f) => f.key))
    const expected = Object.fromEntries(
      Object.entries(base.extras).filter(([k, v]) => keys.has(k) && v !== ''),
    )
    expect(r.value.extras).toEqual(expected)
  })

  it('grounds the setup in the answers only', () => {
    const r = buildPackSetup(id, base)
    if (!r.ok) throw new Error(r.errors.join())
    const { setup } = r.value
    const all = [setup.systemPrompt, ...setup.knowledge.map((d) => d.content)].join('\n')
    expect(all).toContain('from ₹499')
    expect(all).toContain('Price confirmed by the team')
    expect(setup.systemPrompt).toMatch(/never invent/i)
    expect(setup.systemPrompt).toMatch(/hand over/i)
    expect(setup.knowledge.every((d) => d.title && d.content)).toBe(true)
    expect(setup.quickReplies.length).toBeGreaterThan(3)
    expect(setup.pipeline.stages.length).toBeGreaterThan(3)
    const tagNames = setup.tags.map((t) => t.name.toLowerCase())
    expect(new Set(tagNames).size).toBe(tagNames.length)
  })

  it('leaves out optional items the owner did not give', () => {
    const r = buildPackSetup(id, { ...base, googleReviewLink: '', currentOffer: '', paymentMethods: [] })
    if (!r.ok) throw new Error(r.errors.join())
    const names = r.value.setup.templates.map((t) => t.name)
    expect(names).not.toContain('review_request')
    expect(names).not.toContain('current_offer')
    expect(r.value.setup.quickReplies.map((q) => q.title)).not.toContain('Payment options')
  })

  it('produces templates Meta will accept', () => {
    const r = buildPackSetup(id, base)
    if (!r.ok) throw new Error(r.errors.join())
    for (const tpl of r.value.setup.templates) {
      expect(() => validateTemplatePayload(tpl), tpl.name).not.toThrow()
    }
    const names = r.value.setup.templates.map((t) => t.name)
    expect(new Set(names).size).toBe(names.length)
  })

  it('is looked up by id', () => {
    expect(getNichePack(id)).toBe(pack)
  })
})

describe('retail pack rules', () => {
  it('never lets the agent promise stock or discounts, and hands over returns', () => {
    const r = buildPackSetup('retail', base)
    if (!r.ok) throw new Error('invalid')
    const p = r.value.setup.systemPrompt
    expect(p).toMatch(/never confirm stock/i)
    expect(p).toMatch(/discount/i)
    expect(p).toMatch(/return, exchange or refund/i)
    expect(p).toContain('a fashion boutique')
  })
})

describe('dental clinic pack rules', () => {
  const dental = {
    ...base,
    businessName: 'Dentix - The Dental Lounge',
    offerings: [
      { name: 'Root canal treatment', price: '₹5,000 – ₹15,000' },
      { name: 'Dental implants', price: 'from ₹35,000' },
    ],
    extras: { consultation: '₹500', emergency: 'By prior phone call', storeType: 'ignored' },
  }

  it('never lets the assistant act as a dentist', () => {
    const r = buildPackSetup('dental_clinic', dental)
    if (!r.ok) throw new Error(r.errors.join())
    const p = r.value.setup.systemPrompt
    expect(p).toMatch(/never diagnose/i)
    expect(p).toMatch(/never recommend, name or dose any medicine/i)
    expect(p).toMatch(/photo, x-ray or report/i)
    expect(p).toMatch(/call 108/)
    expect(p).toMatch(/final cost is confirmed by the dentist/i)
    expect(p).toMatch(/never confirm an appointment slot yourself/i)
  })

  it('keeps only dental extras and writes them into the knowledge base', () => {
    const r = buildPackSetup('dental_clinic', dental)
    if (!r.ok) throw new Error(r.errors.join())
    expect(r.value.answers).toMatchObject({ extras: { consultation: '₹500', emergency: 'By prior phone call' } })
    const kb = r.value.setup.knowledge.map((d) => d.content).join('\n')
    expect(kb).toContain('₹5,000 – ₹15,000')
    expect(kb).toContain('Consultation fee and what it includes: ₹500')
    expect(kb).not.toContain('ignored')
  })

  it('does not reuse the app-wide appointment_reminder template name', () => {
    const r = buildPackSetup('dental_clinic', dental)
    if (!r.ok) throw new Error(r.errors.join())
    expect(r.value.setup.templates.map((t) => t.name)).not.toContain('appointment_reminder')
  })
})
