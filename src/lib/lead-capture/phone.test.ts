import { describe, expect, it } from 'vitest'
import { parseLeadPhone } from './phone'

describe('parseLeadPhone', () => {
  it.each([
    ['+91 98765 43210', '+919876543210'],
    ['+91-98765-43210', '+919876543210'],
    ['(+91) 98765 43210', '+919876543210'],
    ['0091 98765 43210', '+919876543210'],
    ['+1 (415) 555-1212', '+14155551212'],
  ])('keeps an explicit country code: %s', (raw, expected) => {
    expect(parseLeadPhone(raw, '91')).toBe(expected)
  })

  it.each([
    ['98765 43210', '+919876543210'],
    ['9876543210', '+919876543210'],
    ['098765-43210', '+919876543210'],
    ['919876543210', '+919876543210'],
  ])('adds the default country code to a national number: %s', (raw, expected) => {
    expect(parseLeadPhone(raw, '91')).toBe(expected)
  })

  it('uses the account default, not a hard-coded one', () => {
    expect(parseLeadPhone('4155551212', '1')).toBe('+14155551212')
    expect(parseLeadPhone('+4155551212', '1')).toBe('+4155551212')
  })

  it.each([null, undefined, '', '   ', 'abc', '12345', '98765 4321', '+0123456789', '+91 98765 4321x', '1234567890123456', '+1'])(
    'rejects what cannot be a phone number: %s',
    (raw) => {
      expect(parseLeadPhone(raw, '91')).toBeNull()
    },
  )

  it('refuses a national number when no default country code is usable', () => {
    expect(parseLeadPhone('9876543210', '')).toBeNull()
  })
})
