import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'

const COLUMNS = 'id, contact_id, service, starts_at, ends_at, status, source, channel, notes, created_at, contacts(name, phone)'

/**
 * GET /api/appointments (viewer) — bookings with the contact's name and phone.
 * ?scope=upcoming (default) lists what is still ahead, soonest first; ?scope=past lists
 * what has ended, newest first.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const past = new URL(request.url).searchParams.get('scope') === 'past'
    const now = new Date().toISOString()
    let query = supabase.from('appointments').select(COLUMNS).eq('account_id', accountId)
    query = past ? query.lte('ends_at', now).order('starts_at', { ascending: false }) : query.gt('ends_at', now).order('starts_at', { ascending: true })
    const { data, error } = await query.limit(200)
    if (error) throw error
    return NextResponse.json({ appointments: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
