import type { SupabaseClient } from '@supabase/supabase-js'
import { isAiPaused } from '@/lib/ai-controls/controls'
import { isValidTimeZone } from './slots'

// ============================================================
// After-visit care. When the team marks a visit "completed" the patient gets, on WhatsApp:
//   1. a check-in (`treatment_check_in`) the day after,
//   2. a review request (`review_request`) a few days later,
//   3. a recall (`checkup_recall`) when they are due back, for example six months on.
// Every message is an approved template, so it is valid inside or outside the 24-hour window.
// Rules that keep it from becoming a nuisance:
//   * off until the owner switches it on, per business;
//   * never while the AI pause switch is on, never to someone who opted out;
//   * only between 9 am and 8 pm in the business's time zone;
//   * each message at most once per visit, and a person with several visits gets one every 3 days at most;
//   * a review request is not sent once the patient has written back after the visit
//     (a person should look at that chat first), and never for a missing template;
//   * old visits are not chased: the check-in and review have a maximum age, and a recall
//     is sent only in the 90 days after it falls due.
// The sender is injected so this module never touches Meta directly.
// ============================================================

export const CHECK_IN_TEMPLATE = 'treatment_check_in'
export const REVIEW_TEMPLATE = 'review_request'
export const RECALL_TEMPLATE = 'checkup_recall'

const HOUR = 3_600_000
const DAY = 24 * HOUR
export const SEND_FROM_HOUR = 9
export const SEND_UNTIL_HOUR = 20
/** A visit marked completed longer ago than this gets no check-in or review any more. */
export const CHECK_IN_MAX_AGE_DAYS = 7
export const REVIEW_MAX_AGE_DAYS = 14
/** A recall goes out in this many days after it falls due; an older visit is not chased. */
export const RECALL_GRACE_DAYS = 90
/** A person with several visits gets an aftercare message for a different visit at most this often (days). */
export const MIN_GAP_DAYS = 3
const MAX_SENDS_PER_RUN = 50
/** How far back the scan looks at visit end times (covers a visit marked completed late). */
const SCAN_BACK_DAYS = 45

export interface AftercareSettings {
  enabled: boolean
  checkInAfterHours: number
  reviewEnabled: boolean
  reviewAfterHours: number
  recallEnabled: boolean
  recallAfterDays: number
}

export const DEFAULT_AFTERCARE_SETTINGS: AftercareSettings = {
  enabled: false,
  checkInAfterHours: 24,
  reviewEnabled: true,
  reviewAfterHours: 72,
  recallEnabled: true,
  recallAfterDays: 180,
}

export const AFTERCARE_COLUMNS =
  'aftercare_enabled, checkin_after_hours, review_enabled, review_after_hours, recall_enabled, recall_after_days'

export interface AftercareRow {
  aftercare_enabled: boolean | null
  checkin_after_hours: number | null
  review_enabled: boolean | null
  review_after_hours: number | null
  recall_enabled: boolean | null
  recall_after_days: number | null
}

export function toAftercareSettings(row: AftercareRow | null): AftercareSettings {
  if (!row) return DEFAULT_AFTERCARE_SETTINGS
  return {
    enabled: row.aftercare_enabled === true,
    checkInAfterHours: row.checkin_after_hours ?? DEFAULT_AFTERCARE_SETTINGS.checkInAfterHours,
    reviewEnabled: row.review_enabled !== false,
    reviewAfterHours: row.review_after_hours ?? DEFAULT_AFTERCARE_SETTINGS.reviewAfterHours,
    recallEnabled: row.recall_enabled !== false,
    recallAfterDays: row.recall_after_days ?? DEFAULT_AFTERCARE_SETTINGS.recallAfterDays,
  }
}

const int = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null

/** Validates the settings form. Every limit mirrors the database CHECK constraints. */
export function parseAftercareInput(input: unknown): { ok: true; value: AftercareSettings } | { ok: false } {
  if (typeof input !== 'object' || input === null) return { ok: false }
  const o = input as Record<string, unknown>
  const checkInAfterHours = int(o.checkInAfterHours, 1, 168)
  const reviewAfterHours = int(o.reviewAfterHours, 1, 336)
  const recallAfterDays = int(o.recallAfterDays, 30, 730)
  if (
    checkInAfterHours === null ||
    reviewAfterHours === null ||
    recallAfterDays === null ||
    typeof o.enabled !== 'boolean' ||
    typeof o.reviewEnabled !== 'boolean' ||
    typeof o.recallEnabled !== 'boolean'
  ) {
    return { ok: false }
  }
  return {
    ok: true,
    value: { enabled: o.enabled, checkInAfterHours, reviewEnabled: o.reviewEnabled, reviewAfterHours, recallEnabled: o.recallEnabled, recallAfterDays },
  }
}

// ----- timing rules (pure) -----

/** When the visit counted as done: the day it was marked completed, else when it ended. */
export function doneAt(row: { completed_at?: string | null; ends_at: string }): Date {
  return new Date(row.completed_at ?? row.ends_at)
}

const ageMs = (from: Date, now: Date) => now.getTime() - from.getTime()

export function checkInDue(done: Date, now: Date, s: AftercareSettings): boolean {
  const age = ageMs(done, now)
  return age >= s.checkInAfterHours * HOUR && age <= CHECK_IN_MAX_AGE_DAYS * DAY
}

export function reviewDue(done: Date, now: Date, s: AftercareSettings): boolean {
  const age = ageMs(done, now)
  return age >= s.reviewAfterHours * HOUR && age <= REVIEW_MAX_AGE_DAYS * DAY
}

/** Recalls count from the visit itself (when it ended), not from when it was marked completed. */
export function recallDue(endsAt: Date, now: Date, s: AftercareSettings): boolean {
  const age = ageMs(endsAt, now)
  return age >= s.recallAfterDays * DAY && age <= (s.recallAfterDays + RECALL_GRACE_DAYS) * DAY
}

export function localHour(now: Date, timeZone: string): number {
  try {
    const h = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(now)
    const n = parseInt(h, 10)
    return Number.isFinite(n) ? n : now.getUTCHours()
  } catch {
    return now.getUTCHours()
  }
}

export function withinSendHours(now: Date, timeZone: string): boolean {
  const zone = isValidTimeZone(timeZone) ? timeZone : 'Asia/Kolkata'
  const h = localHour(now, zone)
  return h >= SEND_FROM_HOUR && h < SEND_UNTIL_HOUR
}

/** "20 Dec", the visit day in the business's time zone. */
export function formatVisitDate(d: Date, timeZone: string): string {
  const zone = isValidTimeZone(timeZone) ? timeZone : 'Asia/Kolkata'
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: zone }).format(d)
}

// ----- the runner -----

export type AftercareKind = 'check_in' | 'review' | 'recall'

export interface AftercareMessage {
  accountId: string
  conversationId: string
  contactId: string
  appointmentId: string
  kind: AftercareKind
  template: string
  params: string[]
}

export interface AftercareSummary {
  checked: number
  sent: number
  skipped: number
  failed: number
}

const SENT_COLUMN: Record<AftercareKind, 'checkin_sent_at' | 'review_sent_at' | 'recall_sent_at'> = {
  check_in: 'checkin_sent_at',
  review: 'review_sent_at',
  recall: 'recall_sent_at',
}
const TEMPLATE: Record<AftercareKind, string> = { check_in: CHECK_IN_TEMPLATE, review: REVIEW_TEMPLATE, recall: RECALL_TEMPLATE }

interface Candidate {
  id: string
  contact_id: string
  service: string | null
  starts_at: string
  ends_at: string
  completed_at: string | null
  checkin_sent_at: string | null
  review_sent_at: string | null
  recall_sent_at: string | null
}

const CANDIDATE_COLUMNS = 'id, contact_id, service, starts_at, ends_at, completed_at, checkin_sent_at, review_sent_at, recall_sent_at'

async function loadCandidates(db: SupabaseClient, accountId: string, kind: AftercareKind, s: AftercareSettings, now: Date): Promise<Candidate[]> {
  let q = db
    .from('appointments')
    .select(CANDIDATE_COLUMNS)
    .eq('account_id', accountId)
    .eq('status', 'completed')
    .is(SENT_COLUMN[kind], null)
  if (kind === 'recall') {
    q = q
      .lte('ends_at', new Date(now.getTime() - s.recallAfterDays * DAY).toISOString())
      .gte('ends_at', new Date(now.getTime() - (s.recallAfterDays + RECALL_GRACE_DAYS) * DAY).toISOString())
  } else {
    q = q.gte('ends_at', new Date(now.getTime() - SCAN_BACK_DAYS * DAY).toISOString())
  }
  const { data, error } = await q.order('ends_at', { ascending: true }).limit(100)
  if (error || !data) return []
  return data as Candidate[]
}

async function optedOut(db: SupabaseClient, accountId: string, contactId: string): Promise<boolean> {
  const { data } = await db.from('nurture_contacts').select('opted_out').eq('account_id', accountId).eq('contact_id', contactId)
  return ((data as { opted_out: boolean | null }[] | null) ?? []).some((r) => r.opted_out === true)
}

/**
 * Whether this person already got an aftercare message lately for a different visit. A visit's own
 * check-in, review and recall follow their own timing, so they never block each other.
 */
async function messagedRecently(db: SupabaseClient, accountId: string, contactId: string, exceptId: string, now: Date): Promise<boolean> {
  const { data } = await db
    .from('appointments')
    .select('id, checkin_sent_at, review_sent_at, recall_sent_at')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
  const since = now.getTime() - MIN_GAP_DAYS * DAY
  return ((data as (Pick<Candidate, 'id' | 'checkin_sent_at' | 'review_sent_at' | 'recall_sent_at'>)[] | null) ?? []).some(
    (r) => r.id !== exceptId && [r.checkin_sent_at, r.review_sent_at, r.recall_sent_at].some((t) => t && new Date(t).getTime() > since),
  )
}

async function hasLaterVisit(db: SupabaseClient, accountId: string, c: Candidate): Promise<boolean> {
  const { data } = await db
    .from('appointments')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', c.contact_id)
    .in('status', ['booked', 'confirmed', 'completed'])
    .gt('starts_at', c.starts_at)
    .limit(1)
  return ((data as unknown[] | null) ?? []).length > 0
}

async function wroteBackSince(db: SupabaseClient, conversationId: string, since: Date): Promise<boolean> {
  const { data } = await db
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .gt('created_at', since.toISOString())
    .limit(1)
  return ((data as unknown[] | null) ?? []).length > 0
}

export async function runAftercare(deps: {
  db: SupabaseClient
  send: (m: AftercareMessage) => Promise<boolean>
  now?: Date
}): Promise<AftercareSummary> {
  const { db } = deps
  const now = deps.now ?? new Date()
  const summary: AftercareSummary = { checked: 0, sent: 0, skipped: 0, failed: 0 }

  const { data: accounts, error } = await db
    .from('appointment_settings')
    .select(`account_id, timezone, ${AFTERCARE_COLUMNS}`)
    .eq('aftercare_enabled', true)
    .limit(200)
  if (error || !accounts) return summary

  let budget = MAX_SENDS_PER_RUN
  for (const acct of accounts as (AftercareRow & { account_id: string; timezone: string })[]) {
    if (budget <= 0) break
    const accountId = acct.account_id
    const settings = toAftercareSettings(acct)
    if (!settings.enabled || !withinSendHours(now, acct.timezone)) continue
    if (await isAiPaused(db, accountId)) continue

    const { data: approved } = await db
      .from('message_templates')
      .select('name')
      .eq('account_id', accountId)
      .eq('status', 'APPROVED')
      .in('name', [CHECK_IN_TEMPLATE, REVIEW_TEMPLATE, RECALL_TEMPLATE])
    const have = new Set(((approved as { name: string }[] | null) ?? []).map((t) => t.name))

    const kinds: AftercareKind[] = ['check_in']
    if (settings.reviewEnabled) kinds.push('review')
    if (settings.recallEnabled) kinds.push('recall')

    for (const kind of kinds) {
      if (!have.has(TEMPLATE[kind])) continue
      for (const c of await loadCandidates(db, accountId, kind, settings, now)) {
        if (budget <= 0) break
        summary.checked += 1
        const done = doneAt(c)
        const due =
          kind === 'check_in' ? checkInDue(done, now, settings) : kind === 'review' ? reviewDue(done, now, settings) : recallDue(new Date(c.ends_at), now, settings)
        if (!due) {
          summary.skipped += 1
          continue
        }
        if (await optedOut(db, accountId, c.contact_id)) {
          summary.skipped += 1
          continue
        }
        if (kind === 'recall' && (await hasLaterVisit(db, accountId, c))) {
          summary.skipped += 1
          continue
        }
        if (await messagedRecently(db, accountId, c.contact_id, c.id, now)) {
          summary.skipped += 1
          continue
        }

        const { data: convo } = await db
          .from('conversations')
          .select('id')
          .eq('account_id', accountId)
          .eq('contact_id', c.contact_id)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle()
        const conversationId = (convo as { id?: string } | null)?.id
        if (!conversationId) {
          summary.skipped += 1
          continue
        }
        if (kind === 'review') {
          // They wrote back after the visit: a person should read that before anyone asks for a review.
          const since = c.checkin_sent_at ? new Date(c.checkin_sent_at) : done
          if (await wroteBackSince(db, conversationId, since)) {
            summary.skipped += 1
            continue
          }
        }

        const { data: contact } = await db.from('contacts').select('name').eq('id', c.contact_id).maybeSingle()
        const firstName = ((contact as { name?: string } | null)?.name ?? '').trim().split(/\s+/)[0] || 'there'
        const params = kind === 'check_in' ? [firstName, formatVisitDate(new Date(c.starts_at), acct.timezone)] : [firstName]

        // Claim the visit first, so two overlapping runs cannot both send.
        const column = SENT_COLUMN[kind]
        const { data: claimed } = await db
          .from('appointments')
          .update({ [column]: now.toISOString() })
          .eq('id', c.id)
          .is(column, null)
          .select('id')
        if (((claimed as unknown[] | null) ?? []).length === 0) {
          summary.skipped += 1
          continue
        }

        let ok = false
        try {
          ok = await deps.send({ accountId, conversationId, contactId: c.contact_id, appointmentId: c.id, kind, template: TEMPLATE[kind], params })
        } catch (err) {
          console.error('[aftercare] send failed:', c.id, kind, err instanceof Error ? err.message : err)
        }
        if (!ok) {
          await db.from('appointments').update({ [column]: null }).eq('id', c.id)
          summary.failed += 1
          continue
        }
        summary.sent += 1
        budget -= 1
      }
    }
  }
  return summary
}
