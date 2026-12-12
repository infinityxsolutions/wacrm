import { describe, expect, it } from 'vitest'
import { leadNameFrom, parseLeadPhone } from './lead-phone'

describe('parseLeadPhone', () => {
  it('reads Indian local numbers with or without separators and prefixes', () => {
    expect(parseLeadPhone('9876543210')).toBe('919876543210')
    expect(parseLeadPhone('98765 43210')).toBe('919876543210')
    expect(parseLeadPhone('098765-43210')).toBe('919876543210')
    expect(parseLeadPhone('919876543210')).toBe('919876543210')
    expect(parseLeadPhone('+91 98765 43210')).toBe('919876543210')
    expect(parseLeadPhone('0091 98765 43210')).toBe('919876543210')
  })

  it('reads other countries only with an international prefix', () => {
    expect(parseLeadPhone('+1 (415) 555-1212')).toBe('14155551212')
    expect(parseLeadPhone('4155551212')).toBeNull()
  })

  it('rejects text, several numbers, short and invalid numbers', () => {
    for (const bad of ['', 'call me', 'my number is 9876543210', '9876543210 and 9123456789', '12345', '5876543210', '+abc', 'x'.repeat(50)]) {
      expect(parseLeadPhone(bad)).toBeNull()
    }
  })

  it('honours another default country code', () => {
    expect(parseLeadPhone('447911123456', '44')).toBe('447911123456')
    expect(parseLeadPhone('9876543210', '44')).toBeNull()
  })
})

describe('leadNameFrom', () => {
  it('makes a readable name from a username', () => {
    expect(leadNameFrom('rahul_verma99')).toBe('rahul verma')
    expect(leadNameFrom('ravi')).toBe('ravi')
    expect(leadNameFrom('1234')).toBeNull()
    expect(leadNameFrom(null)).toBeNull()
  })
})
