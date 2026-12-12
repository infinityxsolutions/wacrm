import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { AppointmentError, appointmentErrorResponse } from '@/lib/appointments/errors'
import { parseSettingsInput } from '@/lib/appointments/input'
import { SETTINGS_COLUMNS, toSettings, type SettingsRow } from '@/lib/appointments/store'

/** GET /api/appointments/settings (viewer) — the account's booking settings, or the switched-off defaults. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase.from('appointment_settings').select(SETTINGS_COLUMNS).eq('account_id', accountId).maybeSingle()
    if (error) throw error
    return NextResponse.json({ settings: toSettings((data as SettingsRow | null) ?? null) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/appointments/settings (admin) — replace the booking settings. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseSettingsInput(await request.json().catch(() => null))
    if (!parsed.ok) throw new AppointmentError('invalid')
    const v = parsed.value
    const { error } = await supabase.from('appointment_settings').upsert(
      {
        account_id: accountId,
        enabled: v.enabled,
        timezone: v.timezone,
        hours: v.hours,
        slot_minutes: v.slotMinutes,
        capacity: v.capacity,
        min_notice_hours: v.minNoticeHours,
        max_days_ahead: v.maxDaysAhead,
        reminder_hours_before: v.reminderHoursBefore,
        reminders_enabled: v.remindersEnabled,
      },
      { onConflict: 'account_id' },
    )
    if (error) throw error
    return NextResponse.json({ settings: v })
  } catch (err) {
    return appointmentErrorResponse(err) ?? toErrorResponse(err)
  }
}
