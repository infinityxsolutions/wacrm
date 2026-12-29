import { isAiPaused } from '@/lib/ai-controls/controls'
import { getEntitlements, remaining } from '@/lib/billing/entitlements'
import type { SupabaseClient } from '@supabase/supabase-js'
import { checkEligibility, describeSkip } from './eligibility'
import { businessLabel, noticeParams } from './script'
import { loadCallbackSettings, type CallbackSettings } from './settings'

// ============================================================
// The call-back queue. A lead is queued the moment it arrives; a runner (called
// every few minutes by the cron route) then does one step per lead:
//
//   queued       -> send the approved message first (the reason and the benefit),
//                   wait the owner's delay
//   notice_sent  -> place the call
//   calling      -> the Plivo webhook takes over; hangup finishes the attempt
//
// The settings are re-read and eligibility re-checked before EVERY step, so
// switching calls off, an opt-out, or the end of calling hours stops a pending
// call at once. No message, no call: if the message cannot be sent, the lead is
// not called. Sending and calling are injected, so this module is testable offline.
// ============================================================

const CLAIM_MS = 10 * 60_000
const BATCH = 25
const REPEAT_WINDOW_MS = 7 * 24 * 60 * 60_000

export type EnqueueResult = 'queued' | 'off' | 'source_off' | 'duplicate' | 'failed'

/** Queue a call-back for a new lead. Safe to call twice for the same lead. */
export async function enqueueCallback(
  db: SupabaseClient,
  a: { accountId: string; contactId: string; source: string; service?: string; now?: Date },
): Promise<EnqueueResult> {
  const settings = await loadCallbackSettings(db, a.accountId)
  if (!settings.enabled) return 'off'
  if (await isAiPaused(db, a.accountId)) return 'off'
  if (!(settings.sources as string[]).includes(a.source)) return 'source_off'
  const now = a.now ?? new Date()

  // A lead already handled this week is not queued again, whatever happened last time.
  const since = new Date(now.getTime() - REPEAT_WINDOW_MS).toISOString()
  const { data: prior } = await db
    .from('callback_attempts')
    .select('id')
    .eq('contact_id', a.contactId)
    .gte('created_at', since)
    .limit(1)
  if (Array.isArray(prior) && prior.length > 0) return 'duplicate'

  const { error } = await db.from('callback_attempts').insert({
    account_id: a.accountId,
    contact_id: a.contactId,
    source: a.source,
    service: (a.service ?? '').trim().slice(0, 80),
    status: 'queued',
    attempt_no: 1,
    run_at: now.toISOString(),
  })
  if (error) return (error as { code?: string }).code === '23505' ? 'duplicate' : 'failed'
  return 'queued'
}

export interface RunDeps {
  db: SupabaseClient
  now?: () => Date
  /** Sends the approved message. Throws when it cannot. */
  sendNotice: (a: {
    accountId: string
    contactId: string
    phone: string
    name: string | null
    template: string
    language: string
    params: string[]
  }) => Promise<void>
  /** Places the call. Throws when it cannot. */
  placeCall: (a: { accountId: string; contactId: string; phone: string; attemptId: string }) => Promise<{ callId: string }>
}

export interface RunSummary {
  examined: number
  noticed: number
  called: number
  deferred: number
  skipped: number
  failed: number
  busy: number
}

interface AttemptRow {
  id: string
  account_id: string
  contact_id: string
  source: string
  status: 'queued' | 'notice_sent'
  attempt_no: number
  run_at: string
}

interface ContactRow {
  id: string
  name: string | null
  phone: string | null
  call_opt_out: boolean | null
}

/** No second outbound call to the same person inside this window. */
export const MIN_CALL_GAP_MS = 60 * 60_000

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 250)

export async function runDueCallbacks(deps: RunDeps): Promise<RunSummary> {
  const now = deps.now?.() ?? new Date()
  const summary: RunSummary = { examined: 0, noticed: 0, called: 0, deferred: 0, skipped: 0, failed: 0, busy: 0 }
  const { data } = await deps.db
    .from('callback_attempts')
    .select('id, account_id, contact_id, source, status, attempt_no, run_at')
    .in('status', ['queued', 'notice_sent'])
    .lte('run_at', now.toISOString())
    .order('run_at', { ascending: true })
    .limit(BATCH)
  const rows = (data ?? []) as AttemptRow[]
  const settingsCache = new Map<string, CallbackSettings>()

  for (const row of rows) {
    summary.examined++
    try {
      let settings = settingsCache.get(row.account_id)
      if (!settings) {
        settings = await loadCallbackSettings(deps.db, row.account_id)
        // Paused behaves exactly like switching call-backs off: the pending attempt ends at this step.
        if (await isAiPaused(deps.db, row.account_id)) settings = { ...settings, enabled: false }
        settingsCache.set(row.account_id, settings)
      }
      const outcome = await processAttempt(deps, row, settings, now)
      summary[outcome]++
    } catch (err) {
      summary.failed++
      await deps.db
        .from('callback_attempts')
        .update({ status: 'failed', detail: `Unexpected error: ${message(err)}` })
        .eq('id', row.id)
    }
  }
  return summary
}

type Outcome = 'noticed' | 'called' | 'deferred' | 'skipped' | 'failed' | 'busy'

async function processAttempt(deps: RunDeps, row: AttemptRow, settings: CallbackSettings, now: Date): Promise<Outcome> {
  const { db } = deps
  const { data: contactData } = await db.from('contacts').select('id, name, phone, call_opt_out').eq('id', row.contact_id).maybeSingle()
  const contact = contactData as ContactRow | null
  if (!contact) {
    await db.from('callback_attempts').update({ status: 'skipped', detail: 'Contact no longer exists' }).eq('id', row.id)
    return 'skipped'
  }
  const { data: optedRows } = await db.from('nurture_contacts').select('id').eq('contact_id', contact.id).eq('opted_out', true).limit(1)
  // A polite "no thanks" is not a reason to ring them either.
  const { data: refusedRows } = await db.from('nurture_contacts').select('id').eq('contact_id', contact.id).eq('refusal', 'soft').limit(1)

  const verdict = checkEligibility({
    settings,
    source: row.source,
    contact: {
      phone: contact.phone,
      callOptOut: contact.call_opt_out === true,
      messagingOptedOut: (optedRows?.length ?? 0) > 0 || (refusedRows?.length ?? 0) > 0,
    },
    attemptNo: row.attempt_no,
    now,
  })
  if (!verdict.ok) {
    if (verdict.reason === 'outside_hours' && verdict.retryAt) {
      await db.from('callback_attempts').update({ run_at: verdict.retryAt.toISOString(), detail: describeSkip('outside_hours') }).eq('id', row.id)
      return 'deferred'
    }
    await db
      .from('callback_attempts')
      .update({ status: verdict.reason === 'do_not_call' ? 'opted_out' : 'skipped', detail: describeSkip(verdict.reason) })
      .eq('id', row.id)
    return 'skipped'
  }

  // Plan limits. A read-only account (trial over, unpaid) or one with no voice
  // minutes left is not messaged or called. If the plan cannot be read the
  // attempt carries on, as everywhere else in billing.
  const ent = await getEntitlements(db, row.account_id)
  if (ent && (!ent.writable || remaining(ent, 'voice_minutes_monthly') < 1)) {
    await db
      .from('callback_attempts')
      .update({
        status: 'skipped',
        detail: ent.writable ? 'This month\'s plan voice minutes are used up, so no call was made' : 'The account is read-only, so no call was made',
      })
      .eq('id', row.id)
    return 'skipped'
  }

  // Claim the row so two overlapping runs never do the same step twice.
  const { data: claimed } = await db
    .from('callback_attempts')
    .update({ run_at: new Date(now.getTime() + CLAIM_MS).toISOString() })
    .eq('id', row.id)
    .eq('run_at', row.run_at)
    .select('id')
  if (!Array.isArray(claimed) || claimed.length === 0) return 'busy'

  const phone = contact.phone as string
  if (row.status === 'queued') {
    const { data: account } = await db.from('accounts').select('name').eq('id', row.account_id).maybeSingle()
    const business = businessLabel(settings, (account as { name?: string } | null)?.name)
    try {
      await deps.sendNotice({
        accountId: row.account_id,
        contactId: contact.id,
        phone,
        name: contact.name,
        template: settings.noticeTemplate,
        language: settings.noticeLanguage,
        params: noticeParams(contact.name, business),
      })
    } catch (err) {
      // No message, no call.
      await db.from('callback_attempts').update({ status: 'failed', detail: `Message not sent, so no call was made: ${message(err)}` }).eq('id', row.id)
      return 'failed'
    }
    await db
      .from('callback_attempts')
      .update({
        status: 'notice_sent',
        notice_sent_at: now.toISOString(),
        run_at: new Date(now.getTime() + settings.delayMinutes * 60_000).toISOString(),
        detail: '',
      })
      .eq('id', row.id)
    return 'noticed'
  }

  // One outbound call per person per hour, whoever placed the other one (an automation, a person in the
  // CRM, an earlier attempt). If one just happened, try again after the gap instead of ringing twice.
  const recent = await db
    .from('calls')
    .select('id')
    .eq('contact_id', contact.id)
    .eq('direction', 'outbound')
    .gte('created_at', new Date(now.getTime() - MIN_CALL_GAP_MS).toISOString())
    .in('status', ['ringing', 'in_progress', 'completed', 'missed'])
    .limit(1)
  if (Array.isArray(recent.data) && recent.data.length > 0) {
    await db
      .from('callback_attempts')
      .update({ run_at: new Date(now.getTime() + MIN_CALL_GAP_MS).toISOString(), detail: 'Another call to this person was made in the last hour, so this one waits' })
      .eq('id', row.id)
    return 'deferred'
  }

  try {
    const { callId } = await deps.placeCall({ accountId: row.account_id, contactId: contact.id, phone, attemptId: row.id })
    await db.from('callback_attempts').update({ status: 'calling', call_id: callId, detail: '' }).eq('id', row.id)
    return 'called'
  } catch (err) {
    await db.from('callback_attempts').update({ status: 'failed', detail: `Call could not be placed: ${message(err)}` }).eq('id', row.id)
    return 'failed'
  }
}
