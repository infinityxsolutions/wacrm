import { describe, expect, it } from 'vitest'
import { checkReplyPrices, describeUnlisted, extractAmounts } from './price-guard'

describe('extractAmounts', () => {
  it.each([
    ['Ceramic starts at Rs 9,999 only', [9999]],
    ['Rs. 49999/-', [49999]],
    ['It is ₹18,000.', [18000]],
    ['INR 1,20,000 for the full body', [120000]],
    ['about 10k rs', [10000]],
    ['₹1.5 lakh', [150000]],
    ['2 crore rupees', [20000000]],
    ['9,999 rupees all in', [9999]],
    ['from Rs 49,999 to Rs 59,999', [49999, 59999]],
    ['RS 500 and rs 500', [500]],
  ])('reads %s', (text, expected) => {
    expect(extractAmounts(text).sort((a, b) => a - b)).toEqual(expected)
  })

  it('ignores numbers that are not prices', () => {
    expect(extractAmounts('8-year warranty, call 98765 43210, in 2026, 12 replies, 10% off, studio 3')).toEqual([])
    expect(extractAmounts('Rs 0')).toEqual([])
  })

  it('does not run a sentence full stop into the number', () => {
    expect(extractAmounts('Costs Rs 9,999. Book now')).toEqual([9999])
  })
})

describe('checkReplyPrices', () => {
  const sources = ['PPF from Rs 49,999. Never quote ceramic.', 'Ceramic coating: Rs 18000 (sedan)', null, undefined]

  it('passes replies with no price', () => {
    expect(checkReplyPrices('Which car do you have?', sources)).toEqual({ ok: true })
  })

  it('passes a price the owner wrote, however it is formatted', () => {
    expect(checkReplyPrices('PPF starts at Rs 49,999', sources)).toEqual({ ok: true })
    expect(checkReplyPrices('PPF starts at ₹49999/-', sources)).toEqual({ ok: true })
    expect(checkReplyPrices('Sedan ceramic is Rs 18,000', sources)).toEqual({ ok: true })
  })

  it('blocks a price nobody wrote down', () => {
    expect(checkReplyPrices('Ceramic coating starts at Rs 9,999', sources)).toEqual({ ok: false, unlisted: [9999] })
  })

  it('blocks the whole reply when only one of several prices is unlisted', () => {
    expect(checkReplyPrices('PPF Rs 49,999 or Rs 59,999', sources)).toEqual({ ok: false, unlisted: [59999] })
  })

  it('does not accept a price just because the customer said it', () => {
    // The customer's words are never part of the sources.
    expect(checkReplyPrices('Yes, Rs 9,999 for the ceramic coating', sources).ok).toBe(false)
  })

  it('blocks every price when the owner wrote none', () => {
    expect(checkReplyPrices('Rs 500', ['We are Shine Studio.']).ok).toBe(false)
    expect(checkReplyPrices('Rs 500', []).ok).toBe(false)
  })

  it('describes the problem for the action log', () => {
    expect(describeUnlisted([9999, 59999])).toBe(
      'Reply held back: it quoted Rs 9,999, Rs 59,999, which is not in your instructions, rules or knowledge base',
    )
  })
})
