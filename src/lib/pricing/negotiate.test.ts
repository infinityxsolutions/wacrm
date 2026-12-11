import { describe, expect, it } from 'vitest'
import { askAtRound, CONCESSION_STEPS, evaluateOffer, findFloorBreach, formatRupees, renderPriceList, type PriceBand } from './negotiate'

const band: PriceBand = { name: 'Ceramic coating', maxMinor: 12_000_00, minMinor: 9_000_00 }

describe('askAtRound', () => {
  it('starts at the list price and ends exactly at the minimum', () => {
    expect(askAtRound(band, 0)).toBe(band.maxMinor)
    expect(askAtRound(band, CONCESSION_STEPS)).toBe(band.minMinor)
    expect(askAtRound(band, 99)).toBe(band.minMinor)
  })
  it('never goes below the minimum or above the list price, and only falls', () => {
    const asks = [0, 1, 2, 3].map((r) => askAtRound(band, r))
    for (const a of asks) {
      expect(a).toBeGreaterThanOrEqual(band.minMinor)
      expect(a).toBeLessThanOrEqual(band.maxMinor)
    }
    expect([...asks].sort((x, y) => y - x)).toEqual(asks)
  })
  it('handles a band with no room', () => {
    const flat = { name: 'x', maxMinor: 500_00, minMinor: 500_00 }
    expect([0, 1, 2, 3].map((r) => askAtRound(flat, r))).toEqual([500_00, 500_00, 500_00, 500_00])
  })
  it('treats negative or fractional rounds safely', () => {
    expect(askAtRound(band, -2)).toBe(band.maxMinor)
    expect(askAtRound(band, 0.9)).toBe(band.maxMinor)
  })
})

describe('evaluateOffer', () => {
  it('accepts an offer at or above the current ask, at the ask', () => {
    expect(evaluateOffer(band, 15_000_00, 0)).toEqual({ kind: 'accept', priceMinor: band.maxMinor })
  })
  it('counters a low offer with the next step', () => {
    const d = evaluateOffer(band, 8_000_00, 0)
    expect(d.kind).toBe('counter')
    if (d.kind === 'counter') {
      expect(d.round).toBe(1)
      expect(d.priceMinor).toBe(askAtRound(band, 1))
    }
  })
  it('accepts an offer that meets the next step', () => {
    const next = askAtRound(band, 1)
    expect(evaluateOffer(band, next, 0)).toEqual({ kind: 'accept', priceMinor: next })
  })
  it('hands over when the offer is below the minimum and no room is left', () => {
    expect(evaluateOffer(band, 8_000_00, CONCESSION_STEPS).kind).toBe('handoff')
  })
  it('accepts the minimum itself at the last step', () => {
    expect(evaluateOffer(band, band.minMinor, CONCESSION_STEPS)).toEqual({ kind: 'accept', priceMinor: band.minMinor })
  })
  it('never accepts or counters below the minimum', () => {
    for (let round = 0; round <= 5; round++) {
      for (const offer of [1, 100, 5_000_00, 8_999_99, 9_000_00, 10_000_00, 12_000_00, 50_000_00]) {
        const d = evaluateOffer(band, offer, round)
        if (d.kind !== 'handoff') expect(d.priceMinor).toBeGreaterThanOrEqual(band.minMinor)
      }
    }
  })
  it('re-asks for a nonsense offer without conceding', () => {
    for (const offer of [0, -5, NaN]) {
      expect(evaluateOffer(band, offer, 0)).toEqual({ kind: 'counter', priceMinor: band.maxMinor, round: 0 })
    }
  })
})

describe('findFloorBreach', () => {
  const bands = [band]
  it('flags an amount below the minimum next to the item name', () => {
    expect(findFloorBreach('Ceramic coating is Rs 8,000 for you', bands, [8_000_00])).toEqual({
      item: 'Ceramic coating',
      amountMinor: 8_000_00,
      minMinor: 9_000_00,
    })
  })
  it('allows the minimum and above', () => {
    expect(findFloorBreach('Ceramic coating Rs 9,000', bands, [9_000_00])).toBeNull()
  })
  it('ignores amounts when no priced item is named', () => {
    expect(findFloorBreach('Advance is Rs 500', bands, [500_00])).toBeNull()
  })
  it('has no exemption for small amounts: an advance next to the item is held for a person', () => {
    expect(findFloorBreach('Ceramic coating needs an advance of Rs 500', bands, [500_00])).not.toBeNull()
  })
  it('matches whole words case-insensitively', () => {
    expect(findFloorBreach('CERAMIC COATING at Rs 100', bands, [100_00])).not.toBeNull()
    expect(findFloorBreach('non-ceramic coatings at Rs 100', [{ name: 'ceramic', maxMinor: 5_00, minMinor: 3_00 }], [100_00])).toBeNull()
  })
})

describe('renderPriceList', () => {
  it('lists list prices and never a minimum', () => {
    const text = renderPriceList([{ name: 'Ceramic coating', details: '5 year warranty', maxMinor: 12_000_00 }])
    expect(text).toContain('Ceramic coating: Rs 12,000 (5 year warranty)')
    expect(text).not.toContain('9,000')
    expect(text).toMatch(/Never offer a discount/)
  })
  it('is empty with no items', () => {
    expect(renderPriceList([])).toBe('')
  })
  it('formats with Indian grouping', () => {
    expect(formatRupees(1_25_000_00)).toBe('Rs 1,25,000')
  })
})
