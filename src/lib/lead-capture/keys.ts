import { randomBytes, timingSafeEqual } from 'node:crypto'

/** A URL-safe random key. 18 bytes gives 24 characters, 32 bytes gives 43. */
export function generateKey(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

export const generatePublicKey = () => generateKey(18)
export const generateGoogleKey = () => generateKey(32)

/** The shape every public key has, checked before any database lookup. */
export function isPlausiblePublicKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{16,64}$/.test(key)
}

/** Compares two secrets without leaking, through timing, how much of them matched. */
export function secretsMatch(expected: string, given: unknown): boolean {
  if (typeof given !== 'string' || given.length === 0) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(given)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}
