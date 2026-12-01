import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { createInstagram } from '@/lib/instagram'
import { getConnectionWithToken } from '@/lib/instagram/connection'
import { InstagramRouteError, instagramErrorResponse } from '@/lib/instagram/route-errors'
import { getAccessToken } from '@/lib/instagram/tokens'
import { platformDb } from '@/lib/platform/admin'

/** GET /api/instagram/media (admin+) — recent posts and reels, for choosing which one a comment rule applies to. */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin')
    const service = platformDb()
    const conn = await getConnectionWithToken(service, accountId)
    if (!conn || conn.status !== 'active') throw new InstagramRouteError('not_connected', 409)
    const api = createInstagram()
    const token = await getAccessToken(service, api, conn, { encrypt, decrypt })
    return NextResponse.json({ media: await api.listMedia(token) })
  } catch (err) {
    return instagramErrorResponse(err) ?? toErrorResponse(err)
  }
}
