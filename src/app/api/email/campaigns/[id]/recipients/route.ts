import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getCampaignRecipients, isUuid } from '@/lib/email/recipients'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/email/campaigns/[id]/recipients?status=&offset= — delivery status per recipient (any member). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (!isUuid(id)) return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
    const { supabase, accountId } = await getCurrentAccount()
    const url = new URL(request.url)
    const result = await getCampaignRecipients(supabase, accountId, id, {
      offset: Number(url.searchParams.get('offset')) || 0,
      status: url.searchParams.get('status'),
    })
    return NextResponse.json(result)
  } catch (err) {
    console.error('[email/recipients GET] error:', err)
    return toErrorResponse(err)
  }
}
