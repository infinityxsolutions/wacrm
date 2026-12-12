import { describe, expect, it } from 'vitest'
import { formatMinutes, isValidTimeZone, isWithinCallingHours, localMinutes, nextWindowOpen } from './hours'

// 2026-12-12 is a Saturday. 03:30 UTC is 09:00 in India (UTC+5:30).
const at = (iso: string) => new Date(iso)

describe('localMinutes', () => {
  it('converts to the zone', () => {
    expect(localMinutes(at('2026-12-12T03:30:00Z'), 'Asia/Kolkata')).toBe(540)
    expect(localMinutes(at('2026-12-12T00:00:00Z'), 'UTC')).toBe(0)
  })
  it('is null for an unknown zone', () => {
    expect(localMinutes(new Date(), 'Mars/Olympus')).toBeNull()
    expect(isValidTimeZone('Mars/Olympus')).toBe(false)
    expect(isValidTimeZone('Asia/Kolkata')).toBe(true)
  })
})

describe('isWithinCallingHours', () => {
  const tz = 'Asia/Kolkata'
  it('is inclusive at the start and exclusive at the end', () => {
    expect(isWithinCallingHours(at('2026-12-12T03:30:00Z'), tz, 540, 1200)).toBe(true) // 9:00
    expect(isWithinCallingHours(at('2026-12-12T03:29:00Z'), tz, 540, 1200)).toBe(false) // 8:59
    expect(isWithinCallingHours(at('2026-12-12T14:29:00Z'), tz, 540, 1200)).toBe(true) // 19:59
    expect(isWithinCallingHours(at('2026-12-12T14:30:00Z'), tz, 540, 1200)).toBe(false) // 20:00
  })
  it('never allows a call in an unknown zone', () => {
    expect(isWithinCallingHours(new Date(), 'Nope/Zone', 0, 1440)).toBe(false)
  })
})

describe('nextWindowOpen', () => {
  const tz = 'Asia/Kolkata'
  it('is now when already open', () => {
    const now = at('2026-12-12T06:00:00Z')
    expect(nextWindowOpen(now, tz, 540, 1200)).toBe(now)
  })
  it('waits for this morning when it is before opening', () => {
    expect(nextWindowOpen(at('2026-12-12T01:00:00Z'), tz, 540, 1200)?.toISOString()).toBe('2026-12-12T03:30:00.000Z')
  })
  it('waits for tomorrow morning when it is after closing', () => {
    expect(nextWindowOpen(at('2026-12-12T16:00:00Z'), tz, 540, 1200)?.toISOString()).toBe('2026-12-13T03:30:00.000Z')
  })
  it('is null for an unknown zone', () => {
    expect(nextWindowOpen(new Date(), 'Nope/Zone', 540, 1200)).toBeNull()
  })
})

describe('formatMinutes', () => {
  it('formats hours', () => {
    expect(formatMinutes(540)).toBe('9:00 AM')
    expect(formatMinutes(1200)).toBe('8:00 PM')
    expect(formatMinutes(0)).toBe('12:00 AM')
    expect(formatMinutes(750)).toBe('12:30 PM')
    expect(formatMinutes(1440)).toBe('12:00 AM')
  })
})
