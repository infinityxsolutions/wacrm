import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import {
  ceilingMinor,
  getAverageListPriceMinor,
  getFunnelReport,
  getLostLeads,
  parseDays,
  parseLimit,
  parseMinAgeHours,
} from '@/lib/analytics/funnel'

/**
 * GET /api/analytics/funnel (viewer)
 *   ?days=30            report window, 1 to 365
 *   ?minAgeHours=48     a lead must be at least this old to count as lost
 *   ?limit=50           how many lost leads to list, 1 to 200
 *
 * The funnel and the lost-lead list are counted by the caller's own row-level
 * security. The price list is read with the service role only to take the
 * average LIST price; the private minimum price is never selected.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const params = new URL(request.url).searchParams
    const days = parseDays(params.get('days'))
    const minAgeHours = parseMinAgeHours(params.get('minAgeHours'))
    const limit = parseLimit(params.get('limit'))

    const [report, lostLeads, account, averageListPriceMinor] = await Promise.all([
      getFunnelReport(supabase, accountId, days),
      getLostLeads(supabase, accountId, { days, minAgeHours, limit }),
      supabase.from('accounts').select('default_currency').eq('id', accountId).maybeSingle(),
      getAverageListPriceMinor(supabaseAdmin(), accountId).catch(() => null),
    ])

    return NextResponse.json({
      report,
      lostLeads,
      minAgeHours,
      currency: (account.data as { default_currency?: string } | null)?.default_currency ?? 'INR',
      averageListPriceMinor,
      ceilingMinor: ceilingMinor(report.totals.unconverted, averageListPriceMinor),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
