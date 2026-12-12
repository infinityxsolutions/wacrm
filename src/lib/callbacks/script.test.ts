import { describe, expect, it } from 'vitest'
import { businessLabel, firstName, LINES, noticeParams, NOTICE_TEMPLATE_BODY, openingLine } from './script'

describe('script', () => {
  it('takes a usable first name only', () => {
    expect(firstName('Ravi Kumar')).toBe('Ravi')
    expect(firstName('  ')).toBe('')
    expect(firstName(null)).toBe('')
    expect(firstName('R')).toBe('')
    expect(firstName('9876543210')).toBe('')
  })
  it('names the business from the setting, else the account, else a neutral phrase', () => {
    expect(businessLabel({ businessName: ' Gloss Garage ' }, 'Account')).toBe('Gloss Garage')
    expect(businessLabel({ businessName: '' }, 'Account')).toBe('Account')
    expect(businessLabel({ businessName: '' }, null)).toBe('our team')
  })
  it('fills the template variables', () => {
    expect(noticeParams('Ravi Kumar', 'Gloss Garage')).toEqual(['Ravi', 'Gloss Garage'])
    expect(noticeParams(null, 'Gloss Garage')).toEqual(['there', 'Gloss Garage'])
  })
  it('the opening says it is an AI, why it is calling, the benefit and the recording notice', () => {
    const line = openingLine({ name: 'Ravi Kumar', business: 'Gloss Garage', service: 'ceramic coating' })
    expect(line).toContain('Hello Ravi')
    expect(line).toContain("Gloss Garage's AI assistant")
    expect(line).toContain('I am an AI')
    expect(line).toContain('ceramic coating')
    expect(line).toContain('exact prices and the best quote')
    expect(line).toContain('may be recorded')
  })
  it('the opening still works with no name and no service', () => {
    const line = openingLine({ name: null, business: 'Gloss Garage', service: '' })
    expect(line.startsWith('Hello,')).toBe(true)
    expect(line).toContain('your enquiry.')
  })
  it('the message template carries the same promise and an opt-out', () => {
    expect(NOTICE_TEMPLATE_BODY).toContain('{{1}}')
    expect(NOTICE_TEMPLATE_BODY).toContain('{{2}}')
    expect(NOTICE_TEMPLATE_BODY).toContain('AI')
    expect(NOTICE_TEMPLATE_BODY).toContain('STOP')
  })
  it('no fixed line states a price', () => {
    for (const l of Object.values(LINES)) expect(l).not.toMatch(/\d/)
  })
})
