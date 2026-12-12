import { describe, it, expect } from 'vitest'
import { isAppointmentStatus, parseSettingsInput } from './input'

const good = {
  enabled: true, timezone: 'Asia/Kolkata', hours: { mon: [['09:00', '18:00']] }, slotMinutes: 60, capacity: 2,
  minNoticeHours: 2, maxDaysAhead: 14, reminderHoursBefore: 24, remindersEnabled: true,
}

describe('parseSettingsInput', () => {
  it('accepts a complete, valid form', () => {
    const r = parseSettingsInput(good)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value).toMatchObject({ enabled: true, slotMinutes: 60, capacity: 2, hours: { mon: [['09:00', '18:00']] } })
  })

  it('rejects anything that would break a database constraint', () => {
    const bad: Record<string, unknown>[] = [
      { slotMinutes: 10 }, { slotMinutes: 500 }, { slotMinutes: 60.5 }, { capacity: 0 }, { capacity: 21 },
      { minNoticeHours: -1 }, { minNoticeHours: 169 }, { maxDaysAhead: 0 }, { maxDaysAhead: 61 },
      { reminderHoursBefore: 0 }, { reminderHoursBefore: 73 }, { slotMinutes: '60' },
      { timezone: 'Mars/Base' }, { timezone: '' }, { enabled: 'yes' }, { remindersEnabled: 1 },
      { hours: { mon: [['10:00', '09:00']] } }, { hours: null }, { hours: { funday: [['09:00', '10:00']] } },
    ]
    for (const over of bad) expect(parseSettingsInput({ ...good, ...over }).ok, JSON.stringify(over)).toBe(false)
  })

  it('rejects non-objects and missing fields', () => {
    for (const v of [null, undefined, 'x', 3, []]) expect(parseSettingsInput(v).ok).toBe(false)
    const rest: Record<string, unknown> = { ...good }
    delete rest.capacity
    expect(parseSettingsInput(rest).ok).toBe(false)
  })
})

describe('isAppointmentStatus', () => {
  it('knows the five statuses', () => {
    for (const s of ['booked', 'confirmed', 'cancelled', 'completed', 'no_show']) expect(isAppointmentStatus(s)).toBe(true)
    for (const s of ['done', '', null, 4]) expect(isAppointmentStatus(s)).toBe(false)
  })
})
