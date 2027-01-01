import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { AppointmentError, appointmentErrorResponse } from '@/lib/appointments/errors'
import { AFTERCARE_COLUMNS, parseAftercareInput, toAftercareSettings, type AftercareRow } from '@/lib/appointments/aftercare'

/** GET /api/appointments/aftercare (viewer) — the after-visit care settings, or the switched-off defaults. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase.from('appointment_settings').select(AFTERCARE_COLUMNS).eq('account_id', accountId).maybeSingle()
    // 42703: migration 126 is not applied yet. Show the defaults instead of an error page.
    if (error && (error as { code?: string }).code !== '42703') throw error
    return NextResponse.json({ settings: toAftercareSettings(error ? null : ((data as AftercareRow | null) ?? null)) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/appointments/aftercare (admin) — replace the after-visit care settings. */
export async function PUT(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    assertWritable(await getEntitlements(supabase, accountId))
    const parsed = parseAftercareInput(await request.json().catch(() => null))
    if (!parsed.ok) throw new AppointmentError('invalid')
    const v = parsed.value
    // Only these columns: the booking settings keep their own route and are left untouched.
    const { error } = await supabase.from('appointment_settings').upsert(
      {
        account_id: accountId,
        aftercare_enabled: v.enabled,
        checkin_after_hours: v.checkInAfterHours,
        review_enabled: v.reviewEnabled,
        review_after_hours: v.reviewAfterHours,
        recall_enabled: v.recallEnabled,
        recall_after_days: v.recallAfterDays,
      },
      { onConflict: 'account_id' },
    )
    if (error) throw error
    return NextResponse.json({ settings: v })
  } catch (err) {
    return appointmentErrorResponse(err) ?? toErrorResponse(err)
  }
}
