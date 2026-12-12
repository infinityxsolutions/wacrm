import { describe, expect, it } from 'vitest'
import { generateGoogleKey, generatePublicKey, isPlausiblePublicKey, secretsMatch } from './keys'

describe('keys', () => {
  it('generates URL-safe keys of the expected length that differ each time', () => {
    const a = generatePublicKey()
    const b = generatePublicKey()
    expect(a).toMatch(/^[A-Za-z0-9_-]{24}$/)
    expect(a).not.toBe(b)
    expect(generateGoogleKey()).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(isPlausiblePublicKey(a)).toBe(true)
  })

  it('rejects keys that cannot be ours before any database lookup', () => {
    expect(isPlausiblePublicKey('short')).toBe(false)
    expect(isPlausiblePublicKey('has space in it 123456789')).toBe(false)
    expect(isPlausiblePublicKey("x'; drop table--".padEnd(20, 'a'))).toBe(false)
    expect(isPlausiblePublicKey('a'.repeat(65))).toBe(false)
  })

  it('compares secrets exactly and refuses anything that is not a matching string', () => {
    expect(secretsMatch('secret-value-123', 'secret-value-123')).toBe(true)
    expect(secretsMatch('secret-value-123', 'secret-value-124')).toBe(false)
    expect(secretsMatch('secret-value-123', 'secret-value-12')).toBe(false)
    expect(secretsMatch('secret-value-123', '')).toBe(false)
    expect(secretsMatch('secret-value-123', undefined)).toBe(false)
    expect(secretsMatch('secret-value-123', 12345)).toBe(false)
  })
})
