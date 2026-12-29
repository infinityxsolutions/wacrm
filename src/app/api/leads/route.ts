import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { LEADS_PAGE_SIZE, listLeads, parseLeadFilters, summarizeLeads } from '@/lib/leads/list'

/**
 * GET /api/leads (viewer): every channel's leads in one list, newest first, with counts per
 * channel and campaign for the same period.
 *   ?days=30 &channel=whatsapp_ad &campaign=Name (empty = not known) &tag=<uuid> &q=text &page=1
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const filters = parseLeadFilters(new URL(request.url).searchParams)
    const [list, groups, tags] = await Promise.all([
      listLeads(supabase, accountId, filters),
      summarizeLeads(supabase, accountId, filters.days),
      supabase.from('tags').select('id, name').eq('account_id', accountId).order('name'),
    ])
    return NextResponse.json({ ...list, pageSize: LEADS_PAGE_SIZE, groups, tags: tags.data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
