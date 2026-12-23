import type { SupabaseClient } from '@supabase/supabase-js'
import {
  DEFAULT_APPOINTMENT_SETTINGS,
  isValidTimeZone,
  parseHours,
  type AppointmentSettings,
  type BusyRange,
} from './slots'

export const SETTINGS_COLUMNS =
  'enabled, timezone, hours, slot_minutes, capacity, min_notice_hours, max_days_ahead, reminder_hours_before, reminders_enabled'

export interface SettingsRow {
  enabled: boolean
  timezone: string
  hours: unknown
  slot_minutes: number
  capacity: number
  min_notice_hours: number
  max_days_ahead: number
  reminder_hours_before: number
  reminders_enabled: boolean
}

export function toSettings(row: SettingsRow | null): AppointmentSettings {
  if (!row) return DEFAULT_APPOINTMENT_SETTINGS
  return {
    enabled: row.enabled === true,
    timezone: isValidTimeZone(row.timezone) ? row.timezone : DEFAULT_APPOINTMENT_SETTINGS.timezone,
    hours: parseHours(row.hours) ?? {},
    slotMinutes: row.slot_minutes,
    capacity: row.capacity,
    minNoticeHours: row.min_notice_hours,
    maxDaysAhead: row.max_days_ahead,
    reminderHoursBefore: row.reminder_hours_before,
    remindersEnabled: row.reminders_enabled !== false,
  }
}

/** The account's appointment settings, or the (switched-off) defaults. Server-side. */
export async function loadAppointmentSettings(db: SupabaseClient, accountId: string): Promise<AppointmentSettings> {
  const { data } = await db.from('appointment_settings').select(SETTINGS_COLUMNS).eq('account_id', accountId).maybeSingle()
  return toSettings((data as SettingsRow | null) ?? null)
}

/** Booked and confirmed appointments that touch the window, as busy ranges. */
export async function loadBusyRanges(db: SupabaseClient, accountId: string, from: Date, to: Date): Promise<BusyRange[]> {
  const { data, error } = await db
    .from('appointments')
    .select('starts_at, ends_at')
    .eq('account_id', accountId)
    .in('status', ['booked', 'confirmed'])
    .lt('starts_at', to.toISOString())
    .gt('ends_at', from.toISOString())
    .limit(2000)
  if (error || !data) return []
  return (data as { starts_at: string; ends_at: string }[]).map((r) => ({
    startsAt: new Date(r.starts_at),
    endsAt: new Date(r.ends_at),
  }))
}

export interface UpcomingAppointment {
  id: string
  service: string
  startsAt: Date
  endsAt: Date
  status: 'booked' | 'confirmed'
}

/** The contact's next booking, if any. */
export async function loadUpcomingForContact(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  now: Date,
): Promise<UpcomingAppointment | null> {
  const { data } = await db
    .from('appointments')
    .select('id, service, starts_at, ends_at, status')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .in('status', ['booked', 'confirmed'])
    .gt('ends_at', now.toISOString())
    .order('starts_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  const r = data as { id: string; service: string; starts_at: string; ends_at: string; status: 'booked' | 'confirmed' } | null
  if (!r) return null
  return { id: r.id, service: r.service, startsAt: new Date(r.starts_at), endsAt: new Date(r.ends_at), status: r.status }
}

export interface CancelledAppointment {
  service: string
  startsAt: Date
  /** When it was cancelled (the row's last change). */
  cancelledAt: Date
}

/** The contact's most recently cancelled booking, if that was in the last two weeks. */
export async function loadRecentlyCancelled(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  now: Date,
): Promise<CancelledAppointment | null> {
  const { data } = await db
    .from('appointments')
    .select('service, starts_at, updated_at')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .eq('status', 'cancelled')
    .gt('updated_at', new Date(now.getTime() - 14 * 24 * 3_600_000).toISOString())
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const r = data as { service: string; starts_at: string; updated_at: string } | null
  return r ? { service: r.service, startsAt: new Date(r.starts_at), cancelledAt: new Date(r.updated_at) } : null
}

export type BookResult = { ok: true; id: string } | { ok: false; reason: 'taken' | 'error' }

/** Create one booking through the atomic database function. */
export async function bookAppointment(
  db: SupabaseClient,
  args: {
    accountId: string
    contactId: string
    service: string
    startsAt: Date
    endsAt: Date
    capacity: number
    source: 'ai' | 'manual'
    channel: string
    notes?: string
  },
): Promise<BookResult> {
  const { data, error } = await db.rpc('book_appointment', {
    p_account_id: args.accountId,
    p_contact_id: args.contactId,
    p_service: args.service,
    p_starts_at: args.startsAt.toISOString(),
    p_ends_at: args.endsAt.toISOString(),
    p_capacity: args.capacity,
    p_source: args.source,
    p_channel: args.channel,
    p_notes: args.notes ?? '',
  })
  if (error) {
    console.error('[appointments] booking failed:', error.message)
    return { ok: false, reason: 'error' }
  }
  if (typeof data !== 'string' || !data) return { ok: false, reason: 'taken' }
  return { ok: true, id: data }
}

/**
 * Whether the contact has a live or recent booking. Follow-up nudges stop for them:
 * someone with a booking, or who was just served, should not be chased to book.
 */
export async function hasActiveBooking(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  now: Date,
  recentDays = 14,
): Promise<boolean> {
  const since = new Date(now.getTime() - recentDays * 24 * 3_600_000)
  const { data } = await db
    .from('appointments')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .in('status', ['booked', 'confirmed', 'completed'])
    .gt('ends_at', since.toISOString())
    .limit(1)
  return ((data as unknown[] | null) ?? []).length > 0
}
