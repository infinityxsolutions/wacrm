import { NextResponse } from 'next/server'
import { toErrorResponse, UnauthorizedError } from '@/lib/auth/account'
import { createClient } from '@/lib/supabase/server'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { isPlatformAdminEmail, platformDb } from '@/lib/platform/admin'
import {
  listSwitchable,
  sessionIdFromToken,
  supabaseSwitchStore,
  switchAccount,
  SwitchDeniedError,
  type SwitchUser,
} from '@/lib/auth/switch-account'

async function currentUser(): Promise<SwitchUser> {
  const supabase = await createClient()
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser()
  if (error || !user) throw new UnauthorizedError()
  const {
    data: { session },
  } = await supabase.auth.getSession()
  const sessionId = sessionIdFromToken(session?.access_token, user.id)
  if (!sessionId) throw new UnauthorizedError()
  return { id: user.id, sessionId, email: user.email ?? null, isPlatformAdmin: isPlatformAdminEmail(user.email) }
}

/** GET /api/account/switch — the accounts this person may switch to. */
export async function GET() {
  try {
    const user = await currentUser()
    const accounts = await listSwitchable(supabaseSwitchStore(platformDb()), user)
    return NextResponse.json({ accounts })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/account/switch { accountId } — make that account the active one, in this browser only. */
export async function POST(request: Request) {
  try {
    const user = await currentUser()
    const limit = checkRateLimit(`account-switch:${user.id}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as { accountId?: unknown } | null
    const accountId = typeof body?.accountId === 'string' ? body.accountId : ''
    if (!/^[0-9a-f-]{36}$/i.test(accountId)) {
      return NextResponse.json({ error: 'accountId is required' }, { status: 400 })
    }
    const result = await switchAccount(supabaseSwitchStore(platformDb()), user, accountId)
    return NextResponse.json({ success: true, ...result })
  } catch (err) {
    if (err instanceof SwitchDeniedError) return NextResponse.json({ error: err.message }, { status: 403 })
    return toErrorResponse(err)
  }
}
