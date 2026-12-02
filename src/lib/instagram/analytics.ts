import type { SupabaseClient } from '@supabase/supabase-js'
import { LEAD_STATUSES, type LeadStatus } from './lead-status'

export interface InstagramAnalytics {
  days: number
  /** People who messaged, commented or mentioned the account in the period. */
  engaged: number
  newConversations: number
  inboundMessages: number
  commentsHandled: number
  automatedReplies: number
  aiReplies: number
  leads: Record<LeadStatus, number> & { total: number }
  funnel: { engaged: number; leads: number; booked: number; won: number }
  rates: { leadRate: number; winRate: number }
  topAutomations: { id: string; name: string; hits: number; leads: number }[]
}

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0)

/**
 * Lead-focused report for one business. Runs on the caller's RLS client, so
 * it can only count its own rows. The funnel is the point: how many people
 * engaged, how many became leads with a phone number, how many booked, how
 * many were won.
 */
export async function getInstagramAnalytics(
  db: SupabaseClient,
  accountId: string,
  days: number,
  now: Date = new Date(),
): Promise<InstagramAnalytics> {
  const d = Math.min(Math.max(Math.floor(days) || 30, 1), 365)
  const since = new Date(now.getTime() - d * 86_400_000).toISOString()

  const count = async (query: PromiseLike<{ count: number | null; error: unknown }>) => {
    const { count: c, error } = await query
    if (error) throw error
    return c ?? 0
  }
  const msgs = () => db.from('instagram_messages').select('id', { count: 'exact', head: true }).eq('account_id', accountId).gte('created_at', since)

  const [engaged, newConversations, inboundMessages, commentsHandled, automatedReplies, aiReplies, leadRows, autoRows] = await Promise.all([
    count(db.from('instagram_conversations').select('id', { count: 'exact', head: true }).eq('account_id', accountId).gte('last_message_at', since)),
    count(db.from('instagram_conversations').select('id', { count: 'exact', head: true }).eq('account_id', accountId).gte('created_at', since)),
    count(msgs().eq('direction', 'in')),
    count(msgs().eq('direction', 'in').like('content', '💬 Comment:%')),
    count(msgs().eq('direction', 'out').eq('source', 'automation')),
    count(msgs().eq('direction', 'out').eq('source', 'ai')),
    db.from('instagram_leads').select('status, automation_id').eq('account_id', accountId).gte('captured_at', since).limit(5000),
    db.from('instagram_automations').select('id, name, hit_count').eq('account_id', accountId).order('hit_count', { ascending: false }).limit(5),
  ])
  if (leadRows.error) throw leadRows.error
  if (autoRows.error) throw autoRows.error

  const leads = { total: 0, new: 0, contacted: 0, booked: 0, won: 0, lost: 0 } as InstagramAnalytics['leads']
  const perAutomation = new Map<string, number>()
  for (const r of (leadRows.data ?? []) as { status: LeadStatus; automation_id: string | null }[]) {
    leads.total++
    if (LEAD_STATUSES.includes(r.status)) leads[r.status]++
    if (r.automation_id) perAutomation.set(r.automation_id, (perAutomation.get(r.automation_id) ?? 0) + 1)
  }
  // A won lead was booked first, so "booked" in the funnel includes won.
  const booked = leads.booked + leads.won

  return {
    days: d,
    engaged,
    newConversations,
    inboundMessages,
    commentsHandled,
    automatedReplies,
    aiReplies,
    leads,
    funnel: { engaged, leads: leads.total, booked, won: leads.won },
    rates: { leadRate: pct(leads.total, engaged), winRate: pct(leads.won, leads.total) },
    topAutomations: ((autoRows.data ?? []) as { id: string; name: string; hit_count: number }[]).map((a) => ({
      id: a.id,
      name: a.name,
      hits: a.hit_count,
      leads: perAutomation.get(a.id) ?? 0,
    })),
  }
}
