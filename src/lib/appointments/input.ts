import { isValidTimeZone, parseHours, type AppointmentSettings } from './slots'

export type SettingsInput =
  | { ok: true; value: AppointmentSettings }
  | { ok: false }

const int = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null

/** Validates the settings form. Every limit mirrors the database CHECK constraints. */
export function parseSettingsInput(input: unknown): SettingsInput {
  if (typeof input !== 'object' || input === null) return { ok: false }
  const o = input as Record<string, unknown>
  const hours = parseHours(o.hours)
  const slotMinutes = int(o.slotMinutes, 15, 480)
  const capacity = int(o.capacity, 1, 20)
  const minNoticeHours = int(o.minNoticeHours, 0, 168)
  const maxDaysAhead = int(o.maxDaysAhead, 1, 60)
  const reminderHoursBefore = int(o.reminderHoursBefore, 1, 72)
  if (
    !hours ||
    slotMinutes === null ||
    capacity === null ||
    minNoticeHours === null ||
    maxDaysAhead === null ||
    reminderHoursBefore === null ||
    typeof o.enabled !== 'boolean' ||
    typeof o.remindersEnabled !== 'boolean' ||
    !isValidTimeZone(o.timezone) ||
    o.timezone.length > 64
  ) {
    return { ok: false }
  }
  return {
    ok: true,
    value: {
      enabled: o.enabled,
      timezone: o.timezone,
      hours,
      slotMinutes,
      capacity,
      minNoticeHours,
      maxDaysAhead,
      reminderHoursBefore,
      remindersEnabled: o.remindersEnabled,
    },
  }
}

export const APPOINTMENT_STATUSES = ['booked', 'confirmed', 'cancelled', 'completed', 'no_show'] as const
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number]

export function isAppointmentStatus(v: unknown): v is AppointmentStatus {
  return typeof v === 'string' && (APPOINTMENT_STATUSES as readonly string[]).includes(v)
}
