// ============================================================
// Price guard.
//
// The model may only state a rupee amount the owner has actually written down:
// in the business instructions, the goal, the rules, or the knowledge base. A
// price a customer mentions (from an ad, a friend, an old chat) does NOT count,
// otherwise the AI would simply confirm whatever number it is given.
//
// This is a code check on the finished reply, not a request to the model, so it
// holds even when the model ignores its instructions. Pure functions.
// ============================================================

const UNIT_VALUE: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  lakh: 100_000,
  lakhs: 100_000,
  lac: 100_000,
  lacs: 100_000,
  crore: 10_000_000,
  crores: 10_000_000,
  cr: 10_000_000,
}

const NUM = String.raw`(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)`
const UNIT = String.raw`(?:\s*(k|thousand|lakhs?|lacs?|crores?|cr)\b)?`
// "Rs 9,999", "Rs. 9999", "INR 9,999", "₹9,999/-", "Rs 1.5 lakh", "₹10k"
const PREFIXED = new RegExp(String.raw`(?:\brs\.?|\binr\b|₹)\s*${NUM}${UNIT}`, 'gi')
// "9,999 rs", "9999 rupees", "9,999/-", "10k rs"
const SUFFIXED = new RegExp(String.raw`${NUM}${UNIT}\s*(?:\brs\b|\binr\b|\brupees?\b|/-|₹)`, 'gi')

function toAmount(num: string | undefined, unit: string | undefined): number | null {
  if (!num) return null
  const base = Number(num.replace(/,/g, ''))
  if (!Number.isFinite(base)) return null
  const value = Math.round(base * (unit ? (UNIT_VALUE[unit.toLowerCase()] ?? 1) : 1))
  return value > 0 ? value : null
}

/** Every rupee amount written in the text, as whole numbers (commas, "k" and "lakh" resolved). */
export function extractAmounts(text: string): number[] {
  const found = new Set<number>()
  for (const re of [PREFIXED, SUFFIXED]) {
    re.lastIndex = 0
    for (const m of text.matchAll(re)) {
      const v = toAmount(m[1], m[2])
      if (v !== null) found.add(v)
    }
  }
  return [...found]
}

export type PriceCheck = { ok: true } | { ok: false; unlisted: number[] }

/** A reply passes when every rupee amount in it appears in the owner-written sources. */
export function checkReplyPrices(reply: string, sources: (string | null | undefined)[]): PriceCheck {
  const stated = extractAmounts(reply)
  if (stated.length === 0) return { ok: true }
  const allowed = new Set(extractAmounts(sources.filter((s): s is string => typeof s === 'string').join('\n')))
  const unlisted = stated.filter((n) => !allowed.has(n))
  return unlisted.length === 0 ? { ok: true } : { ok: false, unlisted }
}

const fmt = (n: number) => `Rs ${n.toLocaleString('en-IN')}`

/** One line for the owner's action log. */
export function describeUnlisted(unlisted: number[]): string {
  return `Reply held back: it quoted ${unlisted.map(fmt).join(', ')}, which is not in your instructions, rules or knowledge base`
}
