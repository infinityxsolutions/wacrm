import type { SupabaseClient } from '@supabase/supabase-js'
import { summarizeRange } from '@/lib/leads/list'
import { loadChats } from '@/lib/messages/load'
import { countChats } from '@/lib/messages/unified'
import { localDay, safeTimezone } from '@/lib/owner-alerts/alerts'
import { loadAdSpend, type AdSpend } from './ad-spend'
import type { DailyReport, ReportPeriod } from './format'

/**
 * Today so far, yesterday, and everything since the business's first lead. `db` is the
 * service role: every query is limited to `accountId` here.
 */
export async function loadDailyReport(db: SupabaseClient, accountId: string, now: Date = new Date()): Promise<DailyReport> {
  const [{ data: settings }, { data: account }, { data: first }] = await Promise.all([
    db.from('appointment_settings').select('timezone').eq('account_id', accountId).maybeSingle(),
    db.from('accounts').select('default_currency').eq('id', accountId).maybeSingle(),
    db.from('contacts').select('created_at').eq('account_id', accountId).order('created_at', { ascending: true }).limit(1).maybeSingle(),
  ])
  const timezone = safeTimezone((settings as { timezone?: string | null } | null)?.timezone)
  const today = localDay(now, timezone)
  // An hour before midnight is always yesterday, also on a day the clocks change.
  const yesterday = localDay(new Date(today.dayStart.getTime() - 60 * 60 * 1000), timezone)
  const firstAt = (first as { created_at?: string } | null)?.created_at
  const start = localDay(firstAt ? new Date(firstAt) : now, timezone)

  const [spend, todayCounts, yesterdayCounts, totalCounts, chats] = await Promise.all([
    loadAdSpend(db, accountId, start.localDate, today.localDate).catch((): AdSpend => ({ status: 'failed', currency: null, accounts: [], days: [] })),
    countPeriod(db, accountId, today.dayStart, now),
    countPeriod(db, accountId, yesterday.dayStart, today.dayStart),
    countPeriod(db, accountId, start.dayStart, now),
    loadChats(db, accountId, now.getTime()),
  ])
  const ok = spend.status === 'ok'
  const on = (day: string) => (ok ? (spend.days.find((d) => d.day === day)?.spend ?? 0) : null)
  return {
    since: start.localDate,
    today: { ...todayCounts, spend: on(today.localDate) },
    yesterday: { ...yesterdayCounts, spend: on(yesterday.localDate) },
    total: { ...totalCounts, spend: ok ? spend.days.reduce((sum, d) => sum + d.spend, 0) : null },
    needsPerson: countChats(chats).needsPerson,
    currency: spend.currency ?? (account as { default_currency?: string } | null)?.default_currency ?? 'INR',
    spendStatus: spend.status,
    adAccounts: spend.accounts,
  }
}

async function countPeriod(db: SupabaseClient, accountId: string, from: Date, to: Date): Promise<Omit<ReportPeriod, 'spend'>> {
  const since = from.toISOString()
  const until = to.toISOString()
  const head = { count: 'exact', head: true } as const
  const [groups, phones, wa, ig, ms, booked] = await Promise.all([
    summarizeRange(db, accountId, since, until),
    db.from('contacts').select('id', head).eq('account_id', accountId).not('phone', 'is', null).gte('created_at', since).lt('created_at', until),
    db
      .from('messages')
      .select('id, conversations!inner(account_id)', head)
      .eq('conversations.account_id', accountId)
      .eq('sender_type', 'customer')
      .gte('created_at', since)
      .lt('created_at', until),
    db.from('instagram_messages').select('id', head).eq('account_id', accountId).eq('direction', 'in').gte('created_at', since).lt('created_at', until),
    db.from('messenger_messages').select('id', head).eq('account_id', accountId).eq('direction', 'inbound').gte('created_at', since).lt('created_at', until),
    db.from('appointments').select('id', head).eq('account_id', accountId).neq('status', 'cancelled').gte('created_at', since).lt('created_at', until),
  ])
  for (const r of [phones, wa, ig, ms, booked]) if (r.error) throw r.error
  return {
    leads: groups.reduce((sum, g) => sum + g.leads, 0),
    withPhone: phones.count ?? 0,
    messages: (wa.count ?? 0) + (ig.count ?? 0) + (ms.count ?? 0),
    booked: booked.count ?? 0,
  }
}
