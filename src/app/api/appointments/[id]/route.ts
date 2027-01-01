import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { assertWritable, getEntitlements } from '@/lib/billing/entitlements'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AppointmentError, appointmentErrorResponse } from '@/lib/appointments/errors'
import { isAppointmentStatus } from '@/lib/appointments/input'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Ctx = { params: Promise<{ id: string }> }

/**
 * PATCH /api/appointments/[id] (agent) — change a booking's status.
 * Bookings are written only by the server, so the update runs with the service role
 * after the caller's own account is checked against the row.
 */
export async function PATCH(request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    if (!UUID.test(id)) throw new AppointmentError('not_found', 404)
    const { supabase, accountId } = await requireRole('agent')
    assertWritable(await getEntitlements(supabase, accountId))
    const body = (await request.json().catch(() => null)) as { status?: unknown } | null
    if (!body || !isAppointmentStatus(body.status)) throw new AppointmentError('invalid')

    const { data: own } = await supabase.from('appointments').select('id').eq('id', id).eq('account_id', accountId).maybeSingle()
    if (!own) throw new AppointmentError('not_found', 404)

    // completed_at (migration 126) records when a visit was marked completed, for the after-visit
    // messages. Until that migration is applied the column is missing: keep changing the status.
    const change = async (patch: Record<string, unknown>) =>
      supabaseAdmin().from('appointments').update(patch).eq('id', id).eq('account_id', accountId).select('id, status').maybeSingle()
    let { data, error } = await change({ status: body.status, completed_at: body.status === 'completed' ? new Date().toISOString() : null })
    if (error && (error as { code?: string }).code === '42703') ({ data, error } = await change({ status: body.status }))
    if (error) throw error
    if (!data) throw new AppointmentError('not_found', 404)
    return NextResponse.json({ appointment: data })
  } catch (err) {
    return appointmentErrorResponse(err) ?? toErrorResponse(err)
  }
}
