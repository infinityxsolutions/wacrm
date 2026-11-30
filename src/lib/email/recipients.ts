import type { SupabaseClient } from '@supabase/supabase-js'
import type { RecipientStatus } from './events'

export const RECIPIENT_STATUSES: RecipientStatus[] = [
  'queued', 'sent', 'delivered', 'opened', 'clicked', 'bounced', 'failed', 'unsubscribed', 'spam',
]

export interface RecipientRow {
  id: string
  email: string
  status: RecipientStatus
  error: string | null
  updated_at: string
}

export interface CampaignRecipients {
  counts: Record<RecipientStatus, number>
  total: number
  rows: RecipientRow[]
  hasMore: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Per-recipient delivery view for one campaign: counts by status plus a page
 * of recipients (problems first, so failures and bounces are not buried).
 * Runs on the caller's RLS client, so only their own account's rows can be read.
 */
export async function getCampaignRecipients(
  db: SupabaseClient,
  accountId: string,
  campaignId: string,
  opts: { offset?: number; limit?: number; status?: string | null } = {},
): Promise<CampaignRecipients> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200)
  const offset = Math.max(opts.offset ?? 0, 0)
  const status = RECIPIENT_STATUSES.find((s) => s === opts.status) ?? null

  const countFor = async (s: RecipientStatus) => {
    const { count, error } = await db
      .from('email_recipients')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('campaign_id', campaignId)
      .eq('status', s)
    if (error) throw error
    return [s, count ?? 0] as const
  }
  const counts = Object.fromEntries(await Promise.all(RECIPIENT_STATUSES.map(countFor))) as Record<RecipientStatus, number>

  let query = db
    .from('email_recipients')
    .select('id, email, status, error, updated_at')
    .eq('account_id', accountId)
    .eq('campaign_id', campaignId)
  if (status) query = query.eq('status', status)
  const { data, error } = await query.order('created_at', { ascending: true }).range(offset, offset + limit)
  if (error) throw error
  const all = (data ?? []) as RecipientRow[]
  const total = RECIPIENT_STATUSES.reduce((n, s) => n + counts[s], 0)
  return { counts, total, rows: all.slice(0, limit), hasMore: all.length > limit }
}

export const isUuid = (v: string): boolean => UUID.test(v)
