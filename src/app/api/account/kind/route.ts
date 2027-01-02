import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { isSubAccount } from '@/lib/auth/main-account'

/**
 * GET /api/account/kind (any member) — whether the business that is open is a sub-account. Drives
 * what the page hides; the server-side guards do not depend on it. If it cannot be read it says
 * "not a sub-account", which only means the menu keeps its item: the guards still refuse.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    return NextResponse.json({ isSubAccount: await isSubAccount(supabase, accountId) })
  } catch {
    return NextResponse.json({ isSubAccount: false })
  }
}
