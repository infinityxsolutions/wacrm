import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getT } from '@/lib/i18n/translate'
import { loadAiControls, parsePauseInput, setAiPaused } from '@/lib/ai-controls/controls'
import { loadAiFeed } from '@/lib/ai-controls/feed'

const t = getT('Api')

/** GET /api/ai-controls (any member): whether the AI is paused, and what it has done lately. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const [controls, feed] = await Promise.all([loadAiControls(supabase, accountId), loadAiFeed(supabase, accountId)])
    return NextResponse.json({ controls, feed })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PUT /api/ai-controls (admin): pause or resume everything the AI does on its own.
 * Not gated by the plan's write limits: stopping the AI must always be possible.
 */
export async function PUT(request: Request) {
  try {
    const { userId, accountId } = await requireRole('admin')
    const input = parsePauseInput(await request.json().catch(() => null))
    if (!input) return NextResponse.json({ error: t('aiControls.errors.invalid'), code: 'invalid' }, { status: 400 })
    const ok = await setAiPaused(supabaseAdmin(), { accountId, userId, input })
    if (!ok) return NextResponse.json({ error: t('aiControls.errors.saveFailed'), code: 'save_failed' }, { status: 500 })
    return NextResponse.json({ controls: await loadAiControls(supabaseAdmin(), accountId) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
