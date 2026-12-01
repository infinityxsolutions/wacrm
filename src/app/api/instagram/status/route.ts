import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { createInstagram } from '@/lib/instagram'
import { getPublicConnection, instagramRedirectUri } from '@/lib/instagram/connection'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/** GET /api/instagram/status — is Instagram switched on, and this business's connection (any member). */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const connection = await getPublicConnection(supabase, accountId)
    return NextResponse.json({
      configured: createInstagram().enabled,
      connection,
      redirect_uri: instagramRedirectUri(request),
    })
  } catch (err) {
    console.error('[instagram/status] error:', err)
    if (err instanceof Error && err.name !== 'UnauthorizedError' && err.name !== 'ForbiddenError') {
      return NextResponse.json({ error: t('instagram.errors.loadFailed') }, { status: 500 })
    }
    return toErrorResponse(err)
  }
}
