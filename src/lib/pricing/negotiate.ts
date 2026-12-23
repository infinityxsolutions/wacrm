// ============================================================
// Negotiation engine. Pure functions, no I/O.
//
// The owner sets a list price (max) and a minimum (the floor). The AI
// concedes in fixed steps from the list price toward the floor, never
// below it. The floor is enforced here in code, not by asking the model
// nicely: callers use `evaluateOffer` for every price decision and
// `findFloorBreach` on every finished reply.
// All amounts are integers in minor units (paise).
// ============================================================

export interface PriceBand {
  name: string
  maxMinor: number
  minMinor: number
}

/** How many concessions the AI makes between the list price and the floor. */
export const CONCESSION_STEPS = 3

const RUPEE = 100

/** Concessions are rounded to a tidy amount: Rs 10 for small prices, Rs 50 for larger ones. */
function tidyUnit(maxMinor: number): number {
  return (maxMinor >= 5_000 * RUPEE ? 50 : 10) * RUPEE
}

/**
 * The price the AI may ask after `round` concessions (0 = list price). Falls
 * evenly toward the minimum, rounds up to a tidy amount and is clamped so it
 * is never below the minimum or above the list price.
 */
export function askAtRound(band: PriceBand, round: number): number {
  const r = Math.max(0, Math.min(Math.floor(round), CONCESSION_STEPS))
  if (r === 0) return band.maxMinor
  if (r === CONCESSION_STEPS) return band.minMinor
  const raw = band.maxMinor - ((band.maxMinor - band.minMinor) * r) / CONCESSION_STEPS
  const unit = tidyUnit(band.maxMinor)
  const tidy = Math.ceil(raw / unit) * unit
  return Math.min(band.maxMinor, Math.max(band.minMinor, tidy))
}

export type OfferDecision =
  | { kind: 'accept'; priceMinor: number }
  | { kind: 'counter'; priceMinor: number; round: number }
  | { kind: 'handoff'; reason: string }

/**
 * Decide what to do with a customer's offer. `round` is how many concessions
 * have already been made. The AI accepts anything at or above what it is
 * currently allowed to ask, otherwise counters with the next step, and hands
 * the chat to the owner when the customer is below the floor and no more
 * room is left. It never returns a price below the minimum.
 */
export function evaluateOffer(band: PriceBand, offerMinor: number, round: number): OfferDecision {
  if (!Number.isFinite(offerMinor) || offerMinor <= 0) {
    return { kind: 'counter', priceMinor: askAtRound(band, round), round: Math.max(0, round) }
  }
  const current = askAtRound(band, round)
  if (offerMinor >= current) return { kind: 'accept', priceMinor: current }

  const nextRound = Math.min(Math.max(0, Math.floor(round)) + 1, CONCESSION_STEPS)
  const next = askAtRound(band, nextRound)
  if (offerMinor >= next && offerMinor >= band.minMinor) return { kind: 'accept', priceMinor: offerMinor }

  if (current <= band.minMinor) {
    return { kind: 'handoff', reason: `Customer offered below the minimum for ${band.name}` }
  }
  return { kind: 'counter', priceMinor: next, round: nextRound }
}

// ---------- reply guard ----------

export interface FloorBreach {
  item: string
  amountMinor: number
  minMinor: number
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Words too common to tell one service from another. */
const GENERIC = new Set(['and', 'for', 'the', 'per', 'with', 'treatment', 'service', 'package', 'basic', 'full', 'price', 'starting'])

/** Words of 3+ letters without a plural "s", plus numbers such as the 20 in "20 yrs". */
const words = (s: string) =>
  (s.toLowerCase().match(/\p{L}{3,}|\p{N}{2,}/gu) ?? []).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w))

/**
 * The amount is another item's own list price, and the reply talks about that
 * item too: "Implants start at Rs 35,000, and the consultation is Rs 500".
 * It must be the exact list price, so it can't be used to discount anything.
 */
function isAnotherItemsPrice(amount: number, band: PriceBand, bands: readonly PriceBand[], replyWords: ReadonlySet<string>): boolean {
  const own = new Set(words(band.name))
  return bands.some(
    (other) =>
      other !== band &&
      other.maxMinor === amount &&
      words(other.name).some((w) => !GENERIC.has(w) && !own.has(w) && replyWords.has(w)),
  )
}

/**
 * A reply breaks the floor when it names a priced item and states a rupee
 * amount below that item's minimum. `amountsMinor` are the amounts found in
 * the reply (see price-guard `extractAmounts`, converted to minor units).
 * The one exemption is another listed item's exact price when the reply names
 * that item as well. Amounts written elsewhere get none: an owner
 * note like "Rs 12,000 sedan special" must not let the AI undercut the floor.
 * The cost is that a reply naming the item next to a small amount (an advance)
 * is held for a person, which is the safe direction to fail.
 */
export function findFloorBreach(
  reply: string,
  bands: readonly PriceBand[],
  amountsMinor: readonly number[],
): FloorBreach | null {
  const lower = reply.toLowerCase()
  const replyWords = new Set(words(reply))
  for (const band of bands) {
    const name = band.name.trim().toLowerCase()
    if (!name || !new RegExp(`(^|[^a-z0-9])${escapeRegExp(name)}([^a-z0-9]|$)`).test(lower)) continue
    const bad = amountsMinor.find((a) => a < band.minMinor && !isAnotherItemsPrice(a, band, bands, replyWords))
    if (bad !== undefined) return { item: band.name, amountMinor: bad, minMinor: band.minMinor }
  }
  return null
}

// ---------- prompt rendering ----------

/** Whole-rupee display with Indian digit grouping, in a form the price guard recognises. */
export function formatRupees(minor: number): string {
  return `Rs ${Math.round(minor / RUPEE).toLocaleString('en-IN')}`
}

/**
 * The price list as written into the AI's instructions. It carries the list
 * price only and never the minimum, so the model cannot reveal or undercut a
 * number it was never given.
 */
export function renderPriceList(items: readonly { name: string; details: string; maxMinor: number }[]): string {
  if (items.length === 0) return ''
  const lines = items.map((i) => `- ${i.name}: ${formatRupees(i.maxMinor)}${i.details.trim() ? ` (${i.details.trim()})` : ''}`)
  return [
    "The business's price list (the only prices you may state):",
    ...lines,
    'Never offer a discount or any price that is not on this list. If the customer asks for a lower price, say the team will check and hand the chat over.',
  ].join('\n')
}
