import { describe, expect, it } from 'vitest'
import { buildCarDetailingSetup, parseCarDetailingAnswers } from './car-detailing'
import { DEMO_DETAILING_ANSWERS } from './demo-detailing'

describe('DEMO_DETAILING_ANSWERS', () => {
  it('passes the same validation a real detailer would', () => {
    const r = parseCarDetailingAnswers(DEMO_DETAILING_ANSWERS)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.services).toHaveLength(DEMO_DETAILING_ANSWERS.services.length)
  })

  it('prices every size for every service, so the AI never has to guess', () => {
    for (const s of DEMO_DETAILING_ANSWERS.services) {
      expect(Object.keys(s.prices).sort()).toEqual(['hatchback', 'sedan', 'suv'])
    }
  })

  it('generates a full setup', () => {
    const r = parseCarDetailingAnswers(DEMO_DETAILING_ANSWERS)
    if (!r.ok) throw new Error('invalid')
    const setup = buildCarDetailingSetup(r.value)
    expect(setup.knowledge.length).toBeGreaterThan(0)
    expect(setup.templates.length).toBeGreaterThan(0)
  })
})
