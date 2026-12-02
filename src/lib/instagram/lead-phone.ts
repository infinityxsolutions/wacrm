import { parseInternationalPhone } from '@/lib/whatsapp/phone-utils'

/**
 * Read a phone number a customer typed in a DM. Customers rarely type a +, so
 * besides full international numbers we accept a local 10-digit number
 * (assumed to be in `defaultCountryCode`, 91 = India). Returns the digits-only
 * international form ("919876543210") or null. A message with several numbers
 * or lots of other text is NOT treated as a phone number: only a number that
 * makes up essentially the whole message counts.
 */
export function parseLeadPhone(raw: string, defaultCountryCode = '91'): string | null {
  const text = raw.trim()
  if (!text || text.length > 40) return null
  const compact = text.replace(/[\s().-]/g, '')
  if (!/^\+?\d{8,16}$/.test(compact)) return null

  if (compact.startsWith('+')) return parseInternationalPhone(compact)
  if (compact.startsWith('00')) return parseInternationalPhone(`+${compact.slice(2)}`)
  if (defaultCountryCode === '91') {
    if (/^[6-9]\d{9}$/.test(compact)) return `91${compact}`
    if (/^0[6-9]\d{9}$/.test(compact)) return `91${compact.slice(1)}`
    if (/^91[6-9]\d{9}$/.test(compact)) return compact
    return null
  }
  // Another default country: a bare number must already start with that country code.
  return compact.startsWith(defaultCountryCode) ? parseInternationalPhone(`+${compact}`) : null
}

/** Pull a likely first name out of an Instagram username-ish or display text; null when unsure. */
export function leadNameFrom(username: string | null): string | null {
  if (!username) return null
  const cleaned = username.replace(/[._]+/g, ' ').replace(/\d+/g, ' ').trim()
  return cleaned ? cleaned.slice(0, 100) : null
}
