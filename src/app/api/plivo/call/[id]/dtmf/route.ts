import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { loadLiveCallLeg } from '@/lib/plivo/live-call'
import { sendDigits, PlivoApiError } from '@/lib/plivo/client'

const DTMF_PATTERN = /^[0-9*#,]{1,30}$/

/** Dialer pad in the active-call overlay: sends DTMF tones into a live call leg. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('agent')
    const { id: callId } = await params
    const body = await req.json().catch(() => ({}))
    const digits = typeof body.digits === 'string' ? body.digits : ''
    if (!DTMF_PATTERN.test(digits)) {
      return NextResponse.json({ error: 'Invalid digits' }, { status: 400 })
    }

    const leg = await loadLiveCallLeg(accountId, callId)
    if (!leg.ok) return NextResponse.json({ error: leg.error }, { status: leg.status })

    await sendDigits(leg.config.authId, leg.config.authToken, leg.plivoCallUuid, digits)
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    const message = err instanceof PlivoApiError ? `Plivo couldn't send that: ${err.message}` : 'Failed to send digits'
    console.error('[plivo/call/dtmf POST]', err)
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
