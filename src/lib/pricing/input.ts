// Parsing and validation of price-list input. Pure; amounts arrive in whole
// rupees from the owner and are stored in minor units (paise).

export interface PriceInput {
  name: string
  details: string
  maxMinor: number
  minMinor: number
  /** What it sells for right now, or null when there is no offer. */
  offerMinor: number | null
  /** The price is a "starting from" price. */
  startsFrom: boolean
  active: boolean
}

export type PriceParse = { ok: true; value: PriceInput } | { ok: false }

const MAX_RUPEES = 100_000_000

function toMinor(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v.trim()) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > MAX_RUPEES) return null
  return Math.round(n * 100)
}

export function parsePriceInput(body: unknown): PriceParse {
  if (typeof body !== 'object' || body === null) return { ok: false }
  const b = body as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  const details = typeof b.details === 'string' ? b.details.trim() : ''
  const maxMinor = toMinor(b.max)
  const minMinor = toMinor(b.min)
  if (name.length < 1 || name.length > 100 || details.length > 300) return { ok: false }
  if (maxMinor === null || minMinor === null || minMinor > maxMinor) return { ok: false }
  const noOffer = b.offer === undefined || b.offer === null || (typeof b.offer === 'string' && b.offer.trim() === '')
  const offerMinor = noOffer ? null : toMinor(b.offer)
  if (!noOffer && (offerMinor === null || offerMinor < minMinor || offerMinor > maxMinor)) return { ok: false }
  if (b.startsFrom !== undefined && typeof b.startsFrom !== 'boolean') return { ok: false }
  if (b.active !== undefined && typeof b.active !== 'boolean') return { ok: false }
  return { ok: true, value: { name, details, maxMinor, minMinor, offerMinor, startsFrom: b.startsFrom === true, active: b.active !== false } }
}
