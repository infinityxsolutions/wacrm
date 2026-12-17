import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { loadDecryptedPlivoConfig, supabaseAdmin } from '@/lib/plivo/config'
import { hangupCall, PlivoApiError } from '@/lib/plivo/client'

/**
 * Ends a live call leg from the UI — the "End call" button the
 * ActiveCallOverlay never had (see active-call-overlay.tsx: it used to
 * say there was "nothing to hang up from here", which was true only
 * because this route didn't exist yet; src/lib/plivo/client.ts's
 * hangupCall already wrapped Plivo's DELETE /Call/{uuid}/ but nothing
 * called it). Plivo's own hangup_url webhook (the call's `event=hangup`
 * callback) still does the authoritative status/duration write once
 * the DELETE takes effect — this route's local update is just so the
 * UI doesn't sit on "On call" for the second or two until that lands.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('agent')
    const { id: callId } = await params

    const db = supabaseAdmin()
    const { data: call, error } = await db
      .from('calls')
      .select('id, account_id, provider, status, plivo_call_uuid')
      .eq('id', callId)
      .maybeSingle()
    if (error) throw error
    if (!call || call.account_id !== accountId) {
      return NextResponse.json({ error: 'Call not found' }, { status: 404 })
    }
    if (call.provider !== 'plivo' || !call.plivo_call_uuid) {
      return NextResponse.json({ error: 'This call has no live leg to hang up' }, { status: 400 })
    }
    if (call.status === 'completed' || call.status === 'missed' || call.status === 'failed') {
      // Already over — not an error, just nothing to do.
      return NextResponse.json({ ok: true, alreadyEnded: true })
    }

    const config = await loadDecryptedPlivoConfig(accountId)
    if (!config) {
      return NextResponse.json({ error: 'Plivo is not configured for this account' }, { status: 400 })
    }

    try {
      await hangupCall(config.authId, config.authToken, call.plivo_call_uuid)
    } catch (err) {
      // Plivo returns 404 for a leg that already ended on its side
      // (caller hung up a moment earlier) — not a real failure from
      // the agent's point of view, the call is simply over either way.
      if (!(err instanceof PlivoApiError && err.status === 404)) throw err
    }

    await db
      .from('calls')
      .update({ status: 'completed', ended_at: new Date().toISOString() })
      .eq('id', callId)
      .in('status', ['ringing', 'connecting', 'in_progress'])

    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    const message = err instanceof PlivoApiError ? `Plivo couldn't end the call: ${err.message}` : 'Failed to end call'
    console.error('[plivo/call/hangup POST]', err)
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
