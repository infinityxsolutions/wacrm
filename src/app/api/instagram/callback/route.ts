import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { encrypt } from '@/lib/whatsapp/encryption'
import { createInstagram } from '@/lib/instagram'
import { instagramRedirectUri, publicBaseUrl } from '@/lib/instagram/connection'
import { verifyOAuthState } from '@/lib/instagram/oauth-state'
import { platformDb } from '@/lib/platform/admin'

// Behind Railway's proxy `request.url` is the internal address (0.0.0.0:8080),
// so build the redirect from the public site address instead.
const back = (request: Request, params: Record<string, string>) => {
  const url = new URL('/instagram', publicBaseUrl(request))
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  return NextResponse.redirect(url, 303)
}

/**
 * GET /api/instagram/callback — Instagram sends the user back here with a
 * one-time `code` and our signed `state`. We require a signed-in admin whose
 * business and user match the state, so the connection can only ever be
 * attached to the business that started it.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams
  if (q.get('error')) return back(request, { ig_error: 'denied' })

  let accountId: string
  let userId: string
  try {
    const ctx = await requireRole('admin')
    accountId = ctx.accountId
    userId = ctx.userId
  } catch {
    return back(request, { ig_error: 'login' })
  }

  const state = verifyOAuthState(q.get('state'), process.env.INSTAGRAM_APP_SECRET ?? '')
  const code = q.get('code')?.replace(/#_$/, '')
  if (!state || state.accountId !== accountId || state.userId !== userId || !code) {
    return back(request, { ig_error: 'state' })
  }

  const api = createInstagram()
  if (!api.enabled) return back(request, { ig_error: 'not_configured' })

  try {
    const grant = await api.exchangeCode(code, instagramRedirectUri(request))
    const profile = await api.getProfile(grant.accessToken)
    const db = platformDb()

    // One Instagram account belongs to one business.
    const { data: taken, error: takenErr } = await db
      .from('instagram_connections')
      .select('account_id')
      .eq('ig_user_id', profile.ig_user_id)
      .maybeSingle()
    if (takenErr) throw takenErr
    if (taken && (taken as { account_id: string }).account_id !== accountId) return back(request, { ig_error: 'in_use' })

    const { data: mine, error: mineErr } = await db
      .from('instagram_connections')
      .select('id, ig_user_id')
      .eq('account_id', accountId)
      .maybeSingle()
    if (mineErr) throw mineErr
    if (mine && (mine as { ig_user_id: string }).ig_user_id !== profile.ig_user_id) {
      return back(request, { ig_error: 'different_account' })
    }

    const row = {
      account_id: accountId,
      ig_user_id: profile.ig_user_id,
      username: profile.username,
      profile_picture_url: profile.profile_picture_url,
      access_token_enc: encrypt(grant.accessToken),
      token_expires_at: new Date(Date.now() + grant.expiresIn * 1000).toISOString(),
      status: 'active',
      connected_by: userId,
    }
    const { error: saveErr } = mine
      ? await db.from('instagram_connections').update(row).eq('id', (mine as { id: string }).id)
      : await db.from('instagram_connections').insert(row)
    if (saveErr) throw saveErr

    const subscribed = await api.subscribeWebhooks(grant.accessToken)
    return back(request, subscribed ? { connected: '1' } : { connected: '1', webhook: '0' })
  } catch (err) {
    console.error('[instagram/callback] error:', err instanceof Error ? err.message : err)
    return back(request, { ig_error: 'failed' })
  }
}
