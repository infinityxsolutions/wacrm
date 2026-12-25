import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listFormLeads, listLeadForms, type FetchedLead, type LeadForm } from '@/lib/facebook-leads/graph'
import { ingestLead, type IngestInput, type IngestResult } from '@/lib/facebook-leads/ingest'

// ============================================================
// Pull recent leads straight from a Page's lead forms and save any the
// CRM does not have yet. This is the safety net under the `leadgen`
// webhook: a webhook Meta never sent (Page not subscribed, app access
// removed in Leads Access Manager, server down) or a lead whose details
// could not be fetched is caught here. ingestLead skips leads already
// saved, so running it often is harmless.
//
// Runs from the 5-minute cron (each Page at most every SYNC_EVERY_MS)
// and from the Settings "Pull missed leads" button.
// ============================================================

export const SYNC_EVERY_MS = 30 * 60 * 1000
/** Overlap each cron window a little, so a lead on the boundary is never skipped. */
export const SYNC_OVERLAP_MS = 60 * 60 * 1000
/** First run for a Page: look back two days. */
export const FIRST_SYNC_LOOKBACK_MS = 48 * 60 * 60 * 1000
/** Meta keeps lead form leads for 90 days. */
export const MAX_LOOKBACK_DAYS = 90

export interface SyncResult {
  forms: number
  seen: number
  added: number
  failed: number
  error: string | null
}

export interface SyncDeps {
  listLeadForms: (pageId: string, token: string) => Promise<LeadForm[]>
  listFormLeads: (formId: string, token: string, sinceUnix: number) => Promise<FetchedLead[]>
  ingestLead: (db: SupabaseClient, input: IngestInput) => Promise<IngestResult>
}

const defaultDeps: SyncDeps = { listLeadForms, listFormLeads, ingestLead }

const errorText = (err: unknown): string =>
  (err instanceof Error ? err.message : String(err ?? 'unknown error')).slice(0, 500)

/** One Page: every form's leads since `sinceMs` into the CRM. Never throws. */
export async function syncPageLeads(
  db: SupabaseClient,
  page: { accountId: string; pageId: string; pageAccessToken: string },
  sinceMs: number,
  deps: SyncDeps = defaultDeps,
): Promise<SyncResult> {
  const result: SyncResult = { forms: 0, seen: 0, added: 0, failed: 0, error: null }
  let forms: LeadForm[]
  try {
    forms = await deps.listLeadForms(page.pageId, page.pageAccessToken)
  } catch (err) {
    result.error = `Could not read the Page's lead forms: ${errorText(err)}`
    return result
  }
  result.forms = forms.length
  const sinceUnix = Math.floor(sinceMs / 1000)
  const formErrors: string[] = []
  for (const form of forms) {
    let leads: FetchedLead[]
    try {
      leads = await deps.listFormLeads(form.id, page.pageAccessToken, sinceUnix)
    } catch (err) {
      formErrors.push(`${form.name ?? form.id}: ${errorText(err)}`)
      continue
    }
    for (const lead of leads) {
      result.seen++
      try {
        const outcome = await deps.ingestLead(db, {
          accountId: page.accountId,
          pageAccessToken: page.pageAccessToken,
          leadgenId: lead.id,
          pageId: page.pageId,
          lead,
        })
        if (outcome === 'added') result.added++
        if (outcome === 'fetch_failed') result.failed++
      } catch (err) {
        result.failed++
        console.error('[facebook-leads/sync] could not save lead', lead.id, errorText(err))
      }
    }
  }
  if (formErrors.length) result.error = `Could not read leads from ${formErrors.length} form(s): ${formErrors[0]}`.slice(0, 500)
  return result
}

interface ConfigRow {
  account_id: string
  page_id: string
  page_access_token_encrypted: string
  last_synced_at: string | null
}

/** The window for a cron run: since the last run (with overlap), or two days back the first time. */
export function cronSinceMs(lastSyncedAt: string | null, now: number): number {
  const last = lastSyncedAt ? Date.parse(lastSyncedAt) : NaN
  const since = Number.isFinite(last) ? last - SYNC_OVERLAP_MS : now - FIRST_SYNC_LOOKBACK_MS
  return Math.max(since, now - MAX_LOOKBACK_DAYS * 24 * 60 * 60 * 1000)
}

/** Record a run on the Page's settings row. */
export async function recordSync(db: SupabaseClient, accountId: string, startedAt: Date, result: SyncResult): Promise<void> {
  const { error } = await db
    .from('facebook_leads_config')
    .update({ last_synced_at: startedAt.toISOString(), last_sync_error: result.error })
    .eq('account_id', accountId)
  if (error) console.error('[facebook-leads/sync] could not record the run:', error.message)
}

/** Cron: every connected Page that is due. Never throws. */
export async function syncDuePages(
  db: SupabaseClient,
  now: Date = new Date(),
  deps: SyncDeps = defaultDeps,
): Promise<{ pages: number; added: number; failed: number }> {
  const totals = { pages: 0, added: 0, failed: 0 }
  try {
    const { data, error } = await db
      .from('facebook_leads_config')
      .select('account_id, page_id, page_access_token_encrypted, last_synced_at')
      .eq('is_active', true)
    if (error) throw error
    for (const row of (data ?? []) as ConfigRow[]) {
      const last = row.last_synced_at ? Date.parse(row.last_synced_at) : NaN
      if (Number.isFinite(last) && now.getTime() - last < SYNC_EVERY_MS) continue
      let token: string
      try {
        token = decrypt(row.page_access_token_encrypted)
      } catch {
        await recordSync(db, row.account_id, now, { forms: 0, seen: 0, added: 0, failed: 0, error: 'The saved Page token could not be read; save it again in Settings' })
        continue
      }
      const result = await syncPageLeads(
        db,
        { accountId: row.account_id, pageId: row.page_id, pageAccessToken: token },
        cronSinceMs(row.last_synced_at, now.getTime()),
        deps,
      )
      await recordSync(db, row.account_id, now, result)
      totals.pages++
      totals.added += result.added
      totals.failed += result.failed
      if (result.added > 0) console.log(`[facebook-leads/sync] Page ${row.page_id}: ${result.added} lead(s) the webhook missed were saved`)
    }
  } catch (err) {
    console.error('[facebook-leads/sync] cron run failed:', errorText(err))
  }
  return totals
}
