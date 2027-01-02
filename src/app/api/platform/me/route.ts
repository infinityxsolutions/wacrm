import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { isPlatformAdminEmail } from '@/lib/platform/admin'

/**
 * GET /api/platform/me — whether the signed-in user is a platform admin, and whether the Admin
 * link should show. The link is hidden while the active business is a sub-account (a client's
 * business such as Gloss Garage or Dentix), so a client's screen, or a demo screenshot of it,
 * never shows the platform console. `isPlatformAdmin` is unchanged: the Admin page and the
 * platform API still work for a platform admin whichever business is open.
 */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const isPlatformAdmin = isPlatformAdminEmail(user?.email)
  if (!isPlatformAdmin) return NextResponse.json({ isPlatformAdmin: false, showAdminLink: false })

  // If the business cannot be read (or migration 112 is missing), keep the link: never lock the owner out of the console.
  let showAdminLink = true
  try {
    const { supabase: scoped, accountId } = await getCurrentAccount()
    const { data, error } = await scoped.from('accounts').select('parent_account_id').eq('id', accountId).maybeSingle()
    if (!error && data && (data as { parent_account_id: string | null }).parent_account_id) showAdminLink = false
  } catch {
    showAdminLink = true
  }
  return NextResponse.json({ isPlatformAdmin, showAdminLink })
}
