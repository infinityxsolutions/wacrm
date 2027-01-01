// ============================================================
// Owner alerts on WhatsApp — the evening summary.
//
// Called from the nurture job, which cron-job.org runs every 5 minutes.
// For each business with at least one number that wants the summary, once
// it is SUMMARY_HOUR (9 PM) or later in the business's time zone, it counts
// the day's leads and sends one owner_daily_summary to those numbers. The
// owner_alert_log dedupe key (daily_summary:<local date>) keeps it to one a
// day. A day with nothing to report sends nothing.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { localDay, safeTimezone, summaryDue, type OwnerAlert } from './alerts'
import { loadDailyReport } from '@/lib/reports/daily'
import { reportTemplateValues } from '@/lib/reports/format'
import { sendOwnerAlert, type OwnerAlertDeps } from './send'

export interface DailySummaryCounts {
  newLeads: number
  replied: number
  booked: number
  waiting: number
  newLeadNames: string[]
}

export interface DailySummaryRun {
  checked: number
  sent: number
}

/** Send every due evening summary. Never throws. */
export async function runOwnerDailySummaries(deps: OwnerAlertDeps, now: Date = new Date()): Promise<DailySummaryRun> {
  const out: DailySummaryRun = { checked: 0, sent: 0 }
  try {
    const { db } = deps
    const { data: rows, error } = await db
      .from('owner_alert_recipients')
      .select('account_id')
      .eq('enabled', true)
      .contains('events', ['daily_summary'])
    if (error) throw error
    const accounts = [...new Set(((rows ?? []) as { account_id: string }[]).map((r) => r.account_id))]

    for (const accountId of accounts) {
      out.checked += 1
      try {
        const timezone = await loadTimezone(db, accountId)
        if (!summaryDue(now, timezone)) continue
        const { localDate, dayStart } = localDay(now, timezone)
        const dedupe = `daily_summary:${localDate}`

        // Already handled today (sent, skipped or failed): don't count again.
        const { data: done } = await db
          .from('owner_alert_log')
          .select('id')
          .eq('account_id', accountId)
          .eq('dedupe_key', dedupe)
          .limit(1)
        if (Array.isArray(done) && done.length > 0) continue

        const counts = await countDay(db, accountId, dayStart, now)
        if (counts.newLeads + counts.replied + counts.booked + counts.waiting === 0) continue

        // Ad spend is an extra: without it the plain summary still goes out.
        const report = await loadDailyReport(db, accountId, now)
          .then(reportTemplateValues)
          .catch((err) => {
            console.error('[owner-alerts] daily report failed:', err instanceof Error ? err.message : err)
            return undefined
          })
        const alert: OwnerAlert = { event: 'daily_summary', localDate, ...counts, report }
        const result = await sendOwnerAlert(deps, accountId, alert)
        out.sent += result.sent
      } catch (err) {
        console.error('[owner-alerts] summary failed for an account:', err instanceof Error ? err.message : err)
      }
    }
  } catch (err) {
    console.error('[owner-alerts] summary run failed:', err instanceof Error ? err.message : err)
  }
  return out
}

async function loadTimezone(db: SupabaseClient, accountId: string): Promise<string> {
  const { data } = await db.from('appointment_settings').select('timezone').eq('account_id', accountId).maybeSingle()
  return safeTimezone((data as { timezone?: string | null } | null)?.timezone)
}

/** The day's numbers for one business, from the start of its local day until now. */
export async function countDay(db: SupabaseClient, accountId: string, dayStart: Date, now: Date): Promise<DailySummaryCounts> {
  const from = dayStart.toISOString()
  const to = now.toISOString()

  const [newContacts, active, booked] = await Promise.all([
    db
      .from('contacts')
      .select('name', { count: 'exact' })
      .eq('account_id', accountId)
      .gte('created_at', from)
      .lte('created_at', to)
      .order('created_at', { ascending: true })
      .limit(6),
    db
      .from('conversations')
      .select('created_at, last_inbound_at, last_reply_at')
      .eq('account_id', accountId)
      .gte('last_inbound_at', from)
      .limit(1000),
    db
      .from('appointments')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .gte('created_at', from)
      .lte('created_at', to)
      .in('status', ['booked', 'confirmed']),
  ])

  const conversations = (active.data ?? []) as { created_at: string; last_inbound_at: string | null; last_reply_at: string | null }[]
  const t = (v: string | null) => (v ? Date.parse(v) : Number.NaN)
  const startMs = dayStart.getTime()
  const replied = conversations.filter((c) => t(c.created_at) < startMs).length
  const waiting = conversations.filter((c) => {
    const inbound = t(c.last_inbound_at)
    if (Number.isNaN(inbound)) return false
    const reply = t(c.last_reply_at)
    return Number.isNaN(reply) || reply < inbound
  }).length
  const names = ((newContacts.data ?? []) as { name: string | null }[]).map((c) => c.name ?? '').filter(Boolean)

  return {
    newLeads: newContacts.count ?? names.length,
    replied,
    booked: booked.count ?? 0,
    waiting,
    newLeadNames: names,
  }
}
