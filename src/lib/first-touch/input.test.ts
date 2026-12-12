import { describe, it, expect } from 'vitest'
import { parseFirstTouchInput } from './input'

describe('parseFirstTouchInput', () => {
  it('accepts a valid form and trims it', () => {
    expect(parseFirstTouchInput({ enabled: true, templateName: ' lead_welcome ', language: 'en_US' })).toEqual({
      ok: true,
      value: { enabled: true, templateName: 'lead_welcome', language: 'en_US' },
    })
  })
  it('rejects anything the database would refuse', () => {
    const bad = [
      { enabled: 'yes' }, { templateName: 'Lead Welcome' }, { templateName: '' }, { templateName: 'x'.repeat(61) },
      { templateName: 'has-dash' }, { language: '' }, { language: 'english' }, { language: 'e' }, { language: 'en_US_x' },
    ]
    for (const over of bad) expect(parseFirstTouchInput({ enabled: true, templateName: 'lead_welcome', language: 'en', ...over }).ok, JSON.stringify(over)).toBe(false)
    for (const v of [null, undefined, 'x', 3]) expect(parseFirstTouchInput(v).ok).toBe(false)
  })
})
