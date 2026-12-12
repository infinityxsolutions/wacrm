/**
 * Turns a phone number as a visitor typed it into "+<country code><number>", or null.
 *
 * Website forms are filled in by people, so numbers arrive as "98765 43210",
 * "098765-43210", "+91 98765 43210" or "0091 98765 43210". A number with an explicit
 * "+" or "00" is taken as written. Otherwise a 10-digit number (or an 11-digit one with a
 * leading trunk 0) is a national number and gets the account's default country code. An
 * 11 to 15 digit number with no prefix is assumed to carry its country code already.
 * Anything else is rejected rather than guessed at.
 */
export function parseLeadPhone(raw: string | null | undefined, defaultCountryCode: string): string | null {
  if (!raw) return null
  const compact = raw.trim().replace(/[\s().-]/g, '')
  if (!compact) return null

  let digits: string
  let explicit = false
  if (compact.startsWith('+')) {
    digits = compact.slice(1)
    explicit = true
  } else if (compact.startsWith('00')) {
    digits = compact.slice(2)
    explicit = true
  } else {
    digits = compact
  }
  if (!/^\d+$/.test(digits)) return null

  if (!explicit) {
    const cc = defaultCountryCode.replace(/\D/g, '')
    if (!cc) return null
    if (digits.length === 10) digits = cc + digits
    else if (digits.length === 11 && digits.startsWith('0')) digits = cc + digits.slice(1)
    // 11 to 15 digits: assume the country code is already there. Anything shorter is a typo
    // or a missing digit, and guessing a country for it would send messages to a stranger.
    else if (digits.length < 11) return null
  }

  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null
}
