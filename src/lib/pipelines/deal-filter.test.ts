import { expect, it } from 'vitest'
import { dealFilter, parseDealFilter } from './deal-filter'

const NOW = Date.parse('2027-01-01T00:00:00Z')
const deal = (patch: object = {}) => ({ status: 'open' as const, value: 0, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-31T00:00:00Z', ...patch })

it('finds prospects without an amount', () => {
  expect(dealFilter('no_amount', deal(), NOW)).toBe(true)
  expect(dealFilter('no_amount', deal({ value: 1599 }), NOW)).toBe(false)
  expect(dealFilter('no_amount', deal({ status: 'lost' }), NOW)).toBe(false)
})
it('finds prospects quiet for a week', () => {
  expect(dealFilter('idle', deal(), NOW)).toBe(false)
  expect(dealFilter('idle', deal({ updated_at: '2026-12-20T00:00:00Z' }), NOW)).toBe(true)
})
it('ignores an unknown filter', () => expect(parseDealFilter('x')).toBeNull())
