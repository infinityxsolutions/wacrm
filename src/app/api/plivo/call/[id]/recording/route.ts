import { NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, requireRole, toErrorResponse } from '@/lib/auth/account'
import { loadLiveCallLeg } from '@/lib/plivo/live-call'
import { pauseRecording, resumeRecording, PlivoApiError } from '@/lib/plivo/client'

/**
 * "Pause call" / "Resume call" in the overlay — in reality pauses/
 * resumes the recording on the live Plivo leg (see pauseRecording's
 * doc comment in src/lib/plivo/client.ts for why there's no true hold
 * in this call architecture). Body: { action: "pause" | "resume" }.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('agent')
    const { id: callId } = await params
    const body = await req.json().catch(() => ({}))
    const action = body.action === 'pause' || body.action === 'resume' ? body.action : null
    if (!action) return NextResponse.json({ error: 'action must be "pause" or "resume"' }, { status: 400 })

    const leg = await loadLiveCallLeg(accountId, callId)
    if (!leg.ok) return NextResponse.json({ error: leg.error }, { status: leg.status })

    if (action === 'pause') {
      await pauseRecording(leg.config.authId, leg.config.authToken, leg.plivoCallUuid)
    } else {
      await resumeRecording(leg.config.authId, leg.config.authToken, leg.plivoCallUuid)
    }
    return NextResponse.json({ ok: true, recording: action === 'resume' })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
    const message =
      err instanceof PlivoApiError ? `Plivo couldn't update the recording: ${err.message}` : 'Failed to update recording'
    console.error('[plivo/call/recording POST]', err)
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
