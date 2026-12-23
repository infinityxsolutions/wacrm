import { describe, it, expect } from 'vitest'
import {
  availableSlots,
  findSlot,
  freeTimesByDay,
  formatSlot,
  parseClock,
  parseHours,
  slotId,
  spreadSlots,
  zonedToUtc,
  STUDIO_HOURS,
  DEFAULT_APPOINTMENT_SETTINGS,
  type AppointmentSettings,
} from './slots'

const base: AppointmentSettings = {
  ...DEFAULT_APPOINTMENT_SETTINGS,
  enabled: true,
  hours: STUDIO_HOURS,
  timezone: 'Asia/Kolkata', // UTC+5:30, no DST
  slotMinutes: 60,
  minNoticeHours: 2,
  maxDaysAhead: 7,
}

// Fri 2026-12-11 08:00 IST = 02:30 UTC
const now = new Date('2026-12-11T02:30:00Z')

describe('zonedToUtc', () => {
  it('converts a wall clock time in a fixed-offset zone', () => {
    expect(zonedToUtc(2026, 12, 11, 9 * 60, 'Asia/Kolkata').toISOString()).toBe('2026-12-11T03:30:00.000Z')
  })

  it('handles a zone with daylight saving on both sides of the change', () => {
    // New York is UTC-5 in winter and UTC-4 in summer.
    expect(zonedToUtc(2026, 1, 15, 9 * 60, 'America/New_York').toISOString()).toBe('2026-01-15T14:00:00.000Z')
    expect(zonedToUtc(2026, 7, 15, 9 * 60, 'America/New_York').toISOString()).toBe('2026-07-15T13:00:00.000Z')
  })
})

describe('parseClock', () => {
  it('accepts valid times and rejects bad ones', () => {
    expect(parseClock('09:30')).toBe(570)
    expect(parseClock('9:00')).toBe(540)
    expect(parseClock('24:00')).toBe(1440)
    expect(parseClock('25:00')).toBeNull()
    expect(parseClock('09:60')).toBeNull()
    expect(parseClock('nine')).toBeNull()
    expect(parseClock(900)).toBeNull()
  })
})

describe('availableSlots', () => {
  it('is empty when booking is switched off', () => {
    expect(availableSlots({ ...base, enabled: false }, [], now)).toEqual([])
  })

  it('is empty for a zone that does not exist', () => {
    expect(availableSlots({ ...base, timezone: 'Mars/Olympus' }, [], now)).toEqual([])
  })

  it('offers hourly slots inside opening hours and respects the minimum notice', () => {
    const slots = availableSlots(base, [], now)
    // 08:00 IST now + 2h notice: the first slot is 10:00 IST = 04:30 UTC.
    expect(slots[0]!.startsAt.toISOString()).toBe('2026-12-11T04:30:00.000Z')
    // Friday closes at 18:00, so the last slot of the day starts at 17:00 IST.
    const friday = slots.filter((s) => s.startsAt.toISOString().startsWith('2026-12-11'))
    expect(friday[friday.length - 1]!.startsAt.toISOString()).toBe('2026-12-11T11:30:00.000Z')
  })

  it('skips closed days', () => {
    const slots = availableSlots(base, [], now)
    // Sunday 2026-12-13 has no hours.
    expect(slots.some((s) => s.startsAt.toISOString().startsWith('2026-12-13'))).toBe(false)
    expect(slots.some((s) => s.startsAt.toISOString().startsWith('2026-12-14'))).toBe(true)
  })

  it('never offers a slot past the booking window', () => {
    const slots = availableSlots({ ...base, maxDaysAhead: 1 }, [], now)
    const limit = now.getTime() + 24 * 3_600_000
    expect(slots.every((s) => s.startsAt.getTime() <= limit)).toBe(true)
  })

  it('hides a slot that is already full and keeps a slot with spare capacity', () => {
    const ten = zonedToUtc(2026, 12, 11, 10 * 60, 'Asia/Kolkata')
    const eleven = zonedToUtc(2026, 12, 11, 11 * 60, 'Asia/Kolkata')
    const busy = [{ startsAt: ten, endsAt: eleven }]
    const one = availableSlots(base, busy, now)
    expect(one.some((s) => s.startsAt.getTime() === ten.getTime())).toBe(false)
    expect(one.some((s) => s.startsAt.getTime() === eleven.getTime())).toBe(true)

    const two = availableSlots({ ...base, capacity: 2 }, busy, now)
    expect(two.some((s) => s.startsAt.getTime() === ten.getTime())).toBe(true)
  })

  it('counts a booking that overlaps part of a slot', () => {
    const half = zonedToUtc(2026, 12, 11, 10 * 60 + 30, 'Asia/Kolkata')
    const busy = [{ startsAt: half, endsAt: new Date(half.getTime() + 3_600_000) }]
    const slots = availableSlots(base, busy, now)
    const ten = zonedToUtc(2026, 12, 11, 10 * 60, 'Asia/Kolkata').getTime()
    const eleven = zonedToUtc(2026, 12, 11, 11 * 60, 'Asia/Kolkata').getTime()
    expect(slots.some((s) => s.startsAt.getTime() === ten)).toBe(false)
    expect(slots.some((s) => s.startsAt.getTime() === eleven)).toBe(false)
  })

  it('ignores malformed windows instead of throwing', () => {
    const bad = { ...base, hours: { mon: [['x', 'y'], ['12:00', '11:00']] } as never }
    expect(availableSlots(bad, [], now)).toEqual([])
  })

  it('does not offer a slot that would run past closing', () => {
    const slots = availableSlots({ ...base, slotMinutes: 120, hours: { fri: [['09:00', '18:00']] } }, [], new Date('2026-12-10T20:00:00Z'))
    const friday = slots.filter((s) => s.startsAt.toISOString().startsWith('2026-12-11'))
    // 09:00-11:00 ... 15:00-17:00; a 17:00-19:00 slot would overrun 18:00.
    expect(friday).toHaveLength(4)
  })
})

describe('spreadSlots', () => {
  it('limits the number per day and the number of days', () => {
    const slots = availableSlots(base, [], now)
    const spread = spreadSlots(slots, 'Asia/Kolkata', 2, 3)
    const days = new Set(spread.map((s) => s.startsAt.toISOString().slice(0, 10)))
    expect(spread.length).toBeLessThanOrEqual(6)
    expect(days.size).toBeLessThanOrEqual(3)
  })
})

describe('findSlot', () => {
  const slots = availableSlots(base, [], now)
  it('finds a slot by its exact start and rejects everything else', () => {
    const first = slots[0]!
    expect(findSlot(slots, slotId(first.startsAt))).toBe(first)
    expect(findSlot(slots, first.startsAt)).toBe(first)
    expect(findSlot(slots, '2026-12-11T04:31:00Z')).toBeNull()
    expect(findSlot(slots, 'tomorrow at 10')).toBeNull()
    // A wall-clock time needs the business's zone; it is never read as UTC.
    expect(findSlot(slots, '2026-12-11 10:00')).toBeNull()
    expect(findSlot(slots, 12345)).toBeNull()
    expect(findSlot(slots, null)).toBeNull()
  })
})

describe('formatting', () => {
  it('formats a slot in the business zone', () => {
    const start = zonedToUtc(2026, 12, 13, 10 * 60, 'Asia/Kolkata')
    expect(formatSlot(start, 'Asia/Kolkata')).toMatch(/^Sun,? 13 Dec,? 10:00 am$/)
    expect(formatSlot(zonedToUtc(2026, 12, 13, 15 * 60 + 30, 'Asia/Kolkata'), 'Asia/Kolkata')).toMatch(/3:30 pm$/)
  })

  it('makes a compact id without milliseconds', () => {
    expect(slotId(new Date('2026-12-11T04:30:00.000Z'))).toBe('2026-12-11T04:30:00Z')
  })
})

describe('parseHours', () => {
  it('accepts a good schedule and sorts windows', () => {
    expect(parseHours({ mon: [['14:00', '18:00'], ['09:00', '12:00']] })).toEqual({
      mon: [['09:00', '12:00'], ['14:00', '18:00']],
    })
  })
  it('drops empty days', () => {
    expect(parseHours({ mon: [], tue: [['09:00', '10:00']] })).toEqual({ tue: [['09:00', '10:00']] })
  })
  it('rejects bad input', () => {
    expect(parseHours(null)).toBeNull()
    expect(parseHours([])).toBeNull()
    expect(parseHours({ funday: [['09:00', '10:00']] })).toBeNull()
    expect(parseHours({ mon: [['10:00', '09:00']] })).toBeNull()
    expect(parseHours({ mon: [['09:00', '12:00'], ['11:00', '13:00']] })).toBeNull()
    expect(parseHours({ mon: [['09:00']] })).toBeNull()
    expect(parseHours({ mon: 'open' })).toBeNull()
  })
})

describe('freeTimesByDay', () => {
  // A dental clinic: 9:30 am to 8:30 pm, 30-minute visits.
  const clinic = { ...base, slotMinutes: 30, hours: { sat: [['09:30', '20:30']] as [string, string][] }, maxDaysAhead: 2 }
  const at = (m: number) => ({ startsAt: zonedToUtc(2026, 12, 12, m, 'Asia/Kolkata'), endsAt: zonedToUtc(2026, 12, 12, m + 30, 'Asia/Kolkata') })
  const lines = (busy: { startsAt: Date; endsAt: Date }[]) => freeTimesByDay(availableSlots(clinic, busy, now), 'Asia/Kolkata', 30)

  it('shows the whole day, not just the morning', () => {
    expect(lines([])).toEqual(['Sat, 12 Dec = 2026-12-12: 09:30 to 20:00 every 30 min'])
  })

  it('splits the range around a booked time', () => {
    expect(lines([at(17 * 60)])).toEqual(['Sat, 12 Dec = 2026-12-12: 09:30 to 16:30 every 30 min; 17:30 to 20:00 every 30 min'])
  })

  it('spells out the first days and shortens the rest', () => {
    const week = { ...clinic, hours: { sat: clinic.hours.sat, mon: [['09:30', '10:30']] as [string, string][] }, maxDaysAhead: 5 }
    const out = freeTimesByDay(availableSlots(week, [at(17 * 60)], now), 'Asia/Kolkata', 30, 1)
    expect(out[0]).toContain('16:30, 17:30')
    expect(out[0]).not.toContain('17:00')
    expect(out[1]).toBe('Mon, 14 Dec = 2026-12-14: 09:30 to 10:00 every 30 min')
  })

  it('every start time it implies can be booked, in local form', () => {
    const slots = availableSlots(clinic, [], now)
    expect(findSlot(slots, '2026-12-12 17:00', 'Asia/Kolkata')?.startsAt.toISOString()).toBe('2026-12-12T11:30:00.000Z')
    expect(findSlot(slots, '2026-12-12 20:30', 'Asia/Kolkata')).toBeNull()
  })
})
