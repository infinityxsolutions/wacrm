// ============================================================
// Appointment slots: pure, deterministic and timezone-aware.
//
// The business sets opening hours per weekday in its own time zone. This
// module turns those hours into concrete bookable slots, hides the ones that
// are in the past, too soon, too far ahead, or already full, and formats them
// for a customer. Nothing here touches the database or the clock: `now` and
// the existing bookings are passed in, so every rule is easy to test.
// ============================================================

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export type Weekday = (typeof WEEKDAYS)[number]

/** One opening window as "HH:MM" strings, e.g. ["09:00", "18:00"]. */
export type HoursWindow = [string, string]
export type OpeningHours = Partial<Record<Weekday, HoursWindow[]>>

export interface AppointmentSettings {
  enabled: boolean
  timezone: string
  hours: OpeningHours
  slotMinutes: number
  capacity: number
  minNoticeHours: number
  maxDaysAhead: number
  reminderHoursBefore: number
  remindersEnabled: boolean
}

export const DEFAULT_APPOINTMENT_SETTINGS: AppointmentSettings = {
  enabled: false,
  timezone: 'Asia/Kolkata',
  hours: {},
  slotMinutes: 60,
  capacity: 1,
  minNoticeHours: 2,
  maxDaysAhead: 14,
  reminderHoursBefore: 24,
  remindersEnabled: true,
}

/** Mon-Sat 9:00-18:00: a sensible starting point for a detailing studio. */
export const STUDIO_HOURS: OpeningHours = {
  mon: [['09:00', '18:00']],
  tue: [['09:00', '18:00']],
  wed: [['09:00', '18:00']],
  thu: [['09:00', '18:00']],
  fri: [['09:00', '18:00']],
  sat: [['09:00', '18:00']],
}

export interface BusyRange {
  startsAt: Date
  endsAt: Date
}

export interface Slot {
  startsAt: Date
  endsAt: Date
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
    return true
  } catch {
    return false
  }
}

/** "HH:MM" to minutes since midnight, or null when it is not a valid clock time. */
export function parseClock(s: unknown): number | null {
  if (typeof s !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null
  return h * 60 + min
}

interface LocalParts {
  year: number
  month: number // 1-12
  day: number
  minutes: number // since local midnight
}

function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    minutes: (get('hour') % 24) * 60 + get('minute'),
  }
}

/** Offset (zone minus UTC) in ms at a given instant. */
function offsetMs(instant: Date, timeZone: string): number {
  const p = localParts(instant, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, 0, p.minutes)
  const whole = Math.floor(instant.getTime() / MINUTE) * MINUTE
  return asUtc - whole
}

/** The UTC instant at which the wall clock in `timeZone` reads y-m-d and `minutes`. */
export function zonedToUtc(year: number, month: number, day: number, minutes: number, timeZone: string): Date {
  const naive = Date.UTC(year, month - 1, day, 0, minutes)
  let guess = naive - offsetMs(new Date(naive), timeZone)
  // One more pass settles the cases where the offset differs across a DST edge.
  guess = naive - offsetMs(new Date(guess), timeZone)
  return new Date(guess)
}

function overlaps(a: Slot, b: BusyRange): boolean {
  return a.startsAt < b.endsAt && a.endsAt > b.startsAt
}

/**
 * Every slot the business could offer, ignoring bookings and notice. Windows
 * are walked in slot-length steps; a slot that would run past closing is
 * skipped, and so are malformed or empty windows.
 */
function gridSlots(settings: AppointmentSettings, now: Date): Slot[] {
  if (!isValidTimeZone(settings.timezone)) return []
  const today = localParts(now, settings.timezone)
  const slots: Slot[] = []
  for (let offset = 0; offset <= settings.maxDaysAhead; offset += 1) {
    // Calendar arithmetic on the local date; the weekday comes from that date.
    const cal = new Date(Date.UTC(today.year, today.month - 1, today.day + offset))
    const y = cal.getUTCFullYear()
    const m = cal.getUTCMonth() + 1
    const d = cal.getUTCDate()
    const windows = settings.hours[WEEKDAYS[cal.getUTCDay()] as Weekday] ?? []
    for (const w of windows) {
      const open = parseClock(w?.[0])
      const close = parseClock(w?.[1])
      if (open === null || close === null || close <= open) continue
      for (let start = open; start + settings.slotMinutes <= close; start += settings.slotMinutes) {
        slots.push({
          startsAt: zonedToUtc(y, m, d, start, settings.timezone),
          endsAt: zonedToUtc(y, m, d, start + settings.slotMinutes, settings.timezone),
        })
      }
    }
  }
  return slots.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())
}

/**
 * Slots a customer may book right now: on the grid, after the minimum notice,
 * inside the booking window, and with fewer overlapping bookings than the
 * account's capacity. `busy` is every booked or confirmed appointment.
 */
export function availableSlots(
  settings: AppointmentSettings,
  busy: readonly BusyRange[],
  now: Date,
): Slot[] {
  if (!settings.enabled) return []
  const earliest = now.getTime() + settings.minNoticeHours * HOUR
  const latest = now.getTime() + settings.maxDaysAhead * 24 * HOUR
  return gridSlots(settings, now).filter((slot) => {
    const t = slot.startsAt.getTime()
    if (t < earliest || t > latest) return false
    return busy.filter((b) => overlaps(slot, b)).length < settings.capacity
  })
}

/** Soonest slots, spread over several days so the choice is not all one morning. */
export function spreadSlots(slots: readonly Slot[], timeZone: string, perDay = 3, maxDays = 4): Slot[] {
  const out: Slot[] = []
  const perDayCount = new Map<string, number>()
  const days = new Set<string>()
  for (const slot of slots) {
    const p = localParts(slot.startsAt, timeZone)
    const key = `${p.year}-${p.month}-${p.day}`
    if (!days.has(key) && days.size >= maxDays) continue
    const used = perDayCount.get(key) ?? 0
    if (used >= perDay) continue
    days.add(key)
    perDayCount.set(key, used + 1)
    out.push(slot)
  }
  return out
}

/** Finds the available slot that starts at exactly this instant, or null. */
export function findSlot(slots: readonly Slot[], startsAt: unknown): Slot | null {
  if (typeof startsAt !== 'string' && !(startsAt instanceof Date)) return null
  const t = startsAt instanceof Date ? startsAt.getTime() : new Date(startsAt).getTime()
  if (!Number.isFinite(t)) return null
  return slots.find((s) => s.startsAt.getTime() === t) ?? null
}

/** "Sat 13 Dec, 10:00 am" in the business time zone, for a customer to read. */
export function formatSlot(startsAt: Date, timeZone: string): string {
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC'
  const day = new Intl.DateTimeFormat('en-IN', {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(startsAt)
  const time = new Intl.DateTimeFormat('en-IN', {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
    .format(startsAt)
    .replace(/\s?([AP]M)$/i, (_m, ap: string) => ` ${ap.toLowerCase()}`)
  return `${day}, ${time}`
}

/** The slot start as a compact UTC string the model can copy back exactly. */
export function slotId(startsAt: Date): string {
  return startsAt.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

/** Validates the weekday-keyed hours object the settings API receives. */
export function parseHours(input: unknown): OpeningHours | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const out: OpeningHours = {}
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!(WEEKDAYS as readonly string[]).includes(key)) return null
    if (!Array.isArray(value) || value.length > 4) return null
    const windows: HoursWindow[] = []
    for (const w of value) {
      if (!Array.isArray(w) || w.length !== 2) return null
      const open = parseClock(w[0])
      const close = parseClock(w[1])
      if (open === null || close === null || close <= open) return null
      windows.push([String(w[0]).trim(), String(w[1]).trim()])
    }
    // Overlapping windows on one day would double-count slots.
    const sorted = [...windows].sort((a, b) => (parseClock(a[0]) ?? 0) - (parseClock(b[0]) ?? 0))
    for (let i = 1; i < sorted.length; i += 1) {
      if ((parseClock(sorted[i]![0]) ?? 0) < (parseClock(sorted[i - 1]![1]) ?? 0)) return null
    }
    if (windows.length > 0) out[key as Weekday] = sorted
  }
  return out
}
