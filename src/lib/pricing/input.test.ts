import { describe, expect, it } from 'vitest'
import { parsePriceInput } from './input'

describe('parsePriceInput', () => {
  it('converts rupees to minor units', () => {
    expect(parsePriceInput({ name: ' Ceramic ', details: '', max: 12000, min: '9000.50' })).toEqual({
      ok: true,
      value: { name: 'Ceramic', details: '', maxMinor: 1_200_000, minMinor: 900_050, active: true },
    })
  })
  it('rejects a minimum above the list price', () => {
    expect(parsePriceInput({ name: 'x', max: 100, min: 200 }).ok).toBe(false)
  })
  it('rejects zero, negative, NaN and huge amounts', () => {
    for (const bad of [0, -1, 'abc', NaN, 1e12]) expect(parsePriceInput({ name: 'x', max: bad, min: 1 }).ok).toBe(false)
  })
  it('rejects bad names, long details, bad shapes and a non-boolean active', () => {
    expect(parsePriceInput({ name: '  ', max: 1, min: 1 }).ok).toBe(false)
    expect(parsePriceInput({ name: 'x'.repeat(101), max: 1, min: 1 }).ok).toBe(false)
    expect(parsePriceInput({ name: 'x', details: 'y'.repeat(301), max: 1, min: 1 }).ok).toBe(false)
    expect(parsePriceInput(null).ok).toBe(false)
    expect(parsePriceInput({ name: 'x', max: 1, min: 1, active: 'yes' }).ok).toBe(false)
  })
  it('keeps active=false', () => {
    const r = parsePriceInput({ name: 'x', max: 5, min: 5, active: false })
    expect(r.ok && r.value.active).toBe(false)
  })
})
