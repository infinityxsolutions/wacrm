import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { platformDb } from '@/lib/platform/admin'
import { loadDailyReport } from '@/lib/reports/daily'

/** GET /api/reports/daily (admin): spend, leads, messages and cost per lead for today, yesterday and in total. */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin')
    return NextResponse.json({ report: await loadDailyReport(platformDb(), accountId) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
