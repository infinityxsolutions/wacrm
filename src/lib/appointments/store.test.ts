import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { bookAppointment, toSettings } from './store'
import { DEFAULT_APPOINTMENT_SETTINGS } from './slots'

const baseRow = {
  enabled: true, timezone: 'Asia/Kolkata', hours: { mon: [['09:00', '18:00']] },
  slot_minutes: 45, capacity: 2, min_notice_hours: 3, max_days_ahead: 10, reminder_hours_before: 12, reminders_enabled: false,
}

describe('toSettings', () => {
  it('returns the switched-off defaults when there is no row', () => {
    expect(toSettings(null)).toBe(DEFAULT_APPOINTMENT_SETTINGS)
  })
  it('maps a row to settings', () => {
    expect(toSettings(baseRow)).toEqual({
      enabled: true, timezone: 'Asia/Kolkata', hours: { mon: [['09:00', '18:00']] }, slotMinutes: 45, capacity: 2,
      minNoticeHours: 3, maxDaysAhead: 10, reminderHoursBefore: 12, remindersEnabled: false,
    })
  })
  it('falls back safely for a bad zone or malformed hours', () => {
    const s = toSettings({ ...baseRow, timezone: 'Mars/Base', hours: { mon: [['10:00', '09:00']] } })
    expect(s.timezone).toBe('Asia/Kolkata')
    expect(s.hours).toEqual({})
  })
})

describe('bookAppointment', () => {
  const args = { accountId: 'A', contactId: 'C', service: 'PPF', startsAt: new Date('2026-12-12T05:30:00Z'), endsAt: new Date('2026-12-12T06:30:00Z'), capacity: 1, source: 'ai' as const, channel: 'whatsapp' }
  const dbWith = (result: { data: unknown; error: { message: string } | null }) =>
    ({ rpc: vi.fn().mockResolvedValue(result) }) as unknown as SupabaseClient & { rpc: ReturnType<typeof vi.fn> }

  it('returns the new id and passes every argument to the database function', async () => {
    const db = dbWith({ data: 'appt-1', error: null })
    expect(await bookAppointment(db, args)).toEqual({ ok: true, id: 'appt-1' })
    expect(db.rpc).toHaveBeenCalledWith('book_appointment', expect.objectContaining({
      p_account_id: 'A', p_contact_id: 'C', p_service: 'PPF', p_capacity: 1, p_source: 'ai', p_channel: 'whatsapp',
      p_starts_at: '2026-12-12T05:30:00.000Z', p_ends_at: '2026-12-12T06:30:00.000Z',
    }))
  })
  it('reports a taken slot when the function returns nothing', async () => {
    expect(await bookAppointment(dbWith({ data: null, error: null }), args)).toEqual({ ok: false, reason: 'taken' })
  })
  it('reports an error without throwing', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await bookAppointment(dbWith({ data: null, error: { message: 'boom' } }), args)).toEqual({ ok: false, reason: 'error' })
    spy.mockRestore()
  })
})
