import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { buildRunDeps } from '@/lib/callbacks/deps'
import { runDueCallbacks } from '@/lib/callbacks/queue'

/**
 * GET /api/callbacks/cron — runs the due call-back steps (the message first, then the call).
 * Call it every few minutes with the same secret header as the nurture cron:
 *   x-cron-secret: <NURTURE_CRON_SECRET>
 * The nurture cron also runs it, so a schedule that already exists is enough.
 */
export async function GET(request: Request) {
  const expected = process.env.NURTURE_CRON_SECRET
  if (!expected) return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  const supplied = Buffer.from(request.headers.get('x-cron-secret') ?? '')
  const wanted = Buffer.from(expected)
  if (supplied.length !== wanted.length || !timingSafeEqual(supplied, wanted)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const summary = await runDueCallbacks(buildRunDeps(supabaseAdmin()))
  return NextResponse.json({ ok: true, ...summary })
}
