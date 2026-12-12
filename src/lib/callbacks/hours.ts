// ============================================================
// Calling hours. Pure functions over Intl, no I/O.
//
// A call-back may only be placed inside the owner's hours in the owner's time
// zone (default 9:00 to 20:00 India time). Minutes are counted from local
// midnight, so 540 is 9:00 and 1200 is 20:00. A zone that Intl does not know
// is treated as "closed": the safe direction to fail is not calling.
// ============================================================

/** Minutes since local midnight in `timeZone`, or null when the zone is unknown. */
export function localMinutes(now: Date, timeZone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now)
    const h = Number(parts.find((p) => p.type === 'hour')?.value)
    const m = Number(parts.find((p) => p.type === 'minute')?.value)
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null
    return h * 60 + m
  } catch {
    return null
  }
}

export function isValidTimeZone(timeZone: string): boolean {
  return localMinutes(new Date(), timeZone) !== null
}

/** True when `now` falls in [startMin, endMin) local time. */
export function isWithinCallingHours(now: Date, timeZone: string, startMin: number, endMin: number): boolean {
  const m = localMinutes(now, timeZone)
  return m !== null && m >= startMin && m < endMin
}

/**
 * The next moment calling is allowed: `now` itself when already inside the hours, otherwise the
 * start of the next window. Null when the time zone is unknown. Counts in whole minutes, which
 * is exact for zones without daylight saving (India) and within an hour for the rest.
 */
export function nextWindowOpen(now: Date, timeZone: string, startMin: number, endMin: number): Date | null {
  const m = localMinutes(now, timeZone)
  if (m === null) return null
  if (m >= startMin && m < endMin) return now
  const delta = m < startMin ? startMin - m : 1440 - m + startMin
  const base = new Date(now.getTime())
  base.setSeconds(0, 0)
  return new Date(base.getTime() + delta * 60_000)
}

/** "9:00 AM" style label for a minutes-from-midnight value, for the settings page. */
export function formatMinutes(min: number): string {
  const h = Math.floor(min / 60) % 24
  const m = min % 60
  const suffix = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`
}
