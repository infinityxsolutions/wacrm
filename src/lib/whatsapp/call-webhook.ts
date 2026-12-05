/**
 * Handler for Meta's `calls` webhook field (WhatsApp Business Calling API).
 *
 * The route handler at /api/whatsapp/webhook receives every change and
 * delegates here when `change.field === 'calls'`.
 *
 * ─── What this does (Stage 2 of the calling rollout) ─────────────────
 * Logs every inbound call into the `calls` table (074_whatsapp_calls.sql)
 * as it progresses through Meta's two documented events:
 *   - `connect`   — the call is ringing; row created with status 'ringing'.
 *   - `terminate` — the call ended; row updated with final status/duration.
 *
 * This does NOT answer calls (no `pre_accept`/`accept` Graph API call is
 * made here) — there is no SIP/WebRTC media pipeline wired up yet (that's
 * the deferred Stage 6 decision), so every inbound call rings until Meta's
 * own ~30-60s timeout and arrives here as `terminate` with no timing
 * fields, which `statusFromTerminate` below reports as 'missed'. The
 * 075_call_tasks.sql trigger turns that into a CRM task + notification.
 *
 * ─── Setup requirement (out-of-band) ──────────────────────────────────
 * Like the template-lifecycle fields, `calls` is not subscribed to by
 * default — toggle it on in Meta App Dashboard → WhatsApp →
 * Configuration → Webhooks.
 *
 * ─── Multi-tenant note ─────────────────────────────────────────────────
 * Tenancy is resolved the same way as every other webhook branch: by
 * `metadata.phone_number_id` against `whatsapp_config`.
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import { findExistingContact, isUniqueViolation } from '@/lib/contacts/dedupe'

const CALLS_WEBHOOK_FIELD = 'calls'

export function isCallsWebhookField(field: string): boolean {
  return field === CALLS_WEBHOOK_FIELD
}

interface CallEvent {
  id: string
  to?: string
  from?: string
  from_user_id?: string
  from_parent_user_id?: string
  event: 'connect' | 'terminate' | string
  direction: 'USER_INITIATED' | 'BUSINESS_INITIATED' | string
  timestamp: string
  /** Only present on `terminate`. COMPLETED covers both answered AND
   *  unanswered calls — see statusFromTerminate. */
  status?: 'COMPLETED' | 'FAILED' | string
  start_time?: string
  end_time?: string
  duration?: number | string
  errors?: Array<{ code: number; message?: string; error_data?: { details?: string } }>
}

interface CallsWebhookContact {
  profile?: { name?: string; username?: string }
  wa_id?: string
  user_id?: string
  parent_user_id?: string
}

export interface CallsWebhookValue {
  messaging_product: string
  metadata: { phone_number_id: string; display_phone_number: string }
  contacts?: CallsWebhookContact[]
  calls?: CallEvent[]
}

function metaTimestampToIso(timestamp: string | undefined): string | null {
  if (!timestamp) return null
  const seconds = Number.parseInt(timestamp, 10)
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null
}

/**
 * Meta's own wording: "Unanswered calls are reported as COMPLETED without
 * timing fields." So COMPLETED alone doesn't mean answered — only the
 * presence of start_time/end_time does.
 */
function statusFromTerminate(call: CallEvent): 'completed' | 'missed' | 'failed' {
  if (call.status === 'FAILED') return 'failed'
  if (call.start_time && call.end_time) return 'completed'
  return 'missed'
}

/**
 * Find the contact this call belongs to, creating one if needed — same
 * "same number" rule as the message path (contacts/dedupe), but a
 * minimal standalone insert here rather than reusing the message
 * webhook's private findOrCreateContact, which also back-fills BSUID/
 * username fields this payload doesn't carry in the same shape.
 */
async function resolveCallContactId(
  accountId: string,
  configOwnerUserId: string,
  phone: string | undefined,
  name: string | undefined,
  db: SupabaseClient
): Promise<string | null> {
  if (!phone) return null

  const existing = await findExistingContact(db, accountId, phone)
  if (existing) return existing.id

  const { data: created, error } = await db
    .from('contacts')
    .insert({
      account_id: accountId,
      user_id: configOwnerUserId,
      phone,
      name: name || phone,
    })
    .select('id')
    .maybeSingle()

  if (error) {
    // Lost a race with the messages webhook creating the same contact
    // concurrently (a caller who also just texted) — re-resolve rather
    // than drop the call log entry.
    if (isUniqueViolation(error)) {
      const raced = await findExistingContact(db, accountId, phone)
      if (raced) return raced.id
    }
    console.error('[webhook:calls] contact create failed:', error.message)
    return null
  }
  return created?.id ?? null
}

async function processCallEvent(
  call: CallEvent,
  contactPayload: CallsWebhookContact | undefined,
  accountId: string,
  configOwnerUserId: string,
  phoneNumberId: string,
  db: SupabaseClient
): Promise<void> {
  const phone = call.from || contactPayload?.wa_id
  const name = contactPayload?.profile?.name
  const direction = call.direction === 'BUSINESS_INITIATED' ? 'outbound' : 'inbound'

  if (call.event === 'connect') {
    // Idempotent: a redelivered `connect` webhook for the same call_id
    // is a no-op rather than a second row. Deliberately a plain
    // select-then-insert rather than an upsert({onConflict: 'meta_call_id'})
    // — `uq_calls_meta_call_id` is a PARTIAL unique index (WHERE
    // meta_call_id IS NOT NULL, since an outbound call's row is created
    // before Meta assigns one — see 074's comment), and Postgres only
    // honors a plain `ON CONFLICT (col)` as inference against a partial
    // index when the statement's own WHERE clause matches the index's
    // predicate verbatim; PostgREST's upsert doesn't send one, so that
    // would 500 on every call, not just a retried one.
    const { data: existingRow } = await db
      .from('calls')
      .select('id')
      .eq('meta_call_id', call.id)
      .maybeSingle()
    if (existingRow) return

    const contactId = await resolveCallContactId(accountId, configOwnerUserId, phone, name, db)
    const { error } = await db.from('calls').insert({
      account_id: accountId,
      contact_id: contactId,
      phone_number_id: phoneNumberId,
      direction,
      status: 'ringing',
      meta_call_id: call.id,
      started_at: metaTimestampToIso(call.timestamp),
    })
    // A unique-violation here means a concurrent delivery of the same
    // retry won the race between our select and insert — safe to ignore.
    if (error && !isUniqueViolation(error)) {
      console.error('[webhook:calls] connect insert failed:', error.message)
    }
    return
  }

  if (call.event === 'terminate') {
    const durationSeconds = call.duration ? Number(call.duration) : 0
    // Meta bills in 6-second pulses, fractional pulses rounded up.
    const billedPulses = durationSeconds > 0 ? Math.ceil(durationSeconds / 6) : 0
    const status = statusFromTerminate(call)
    const endedAt = metaTimestampToIso(call.timestamp)

    const { data: existingRow } = await db
      .from('calls')
      .select('id')
      .eq('meta_call_id', call.id)
      .maybeSingle()

    if (existingRow) {
      const { error } = await db
        .from('calls')
        .update({
          status,
          ended_at: endedAt,
          duration_seconds: durationSeconds,
          billed_pulses: billedPulses,
        })
        .eq('id', existingRow.id)
      if (error) console.error('[webhook:calls] terminate update failed:', error.message)
      return
    }

    // Defensive: a `terminate` arrived with no prior `connect` row on
    // file (e.g. that delivery was lost) — create it now so the call
    // still shows up in the log instead of vanishing.
    const contactId = await resolveCallContactId(accountId, configOwnerUserId, phone, name, db)
    const { error } = await db.from('calls').insert({
      account_id: accountId,
      contact_id: contactId,
      phone_number_id: phoneNumberId,
      direction,
      status,
      meta_call_id: call.id,
      ended_at: endedAt,
      duration_seconds: durationSeconds,
      billed_pulses: billedPulses,
    })
    if (error) console.error('[webhook:calls] terminate insert failed:', error.message)
  }
}

export async function handleCallsWebhookChange(
  value: CallsWebhookValue,
  db: SupabaseClient
): Promise<void> {
  if (!value.calls || value.calls.length === 0) return
  const phoneNumberId = value.metadata?.phone_number_id
  if (!phoneNumberId) {
    console.error('[webhook:calls] no phone_number_id on calls webhook payload')
    return
  }

  const { data: configRows, error: configError } = await db
    .from('whatsapp_config')
    .select('account_id, user_id')
    .eq('phone_number_id', phoneNumberId)

  if (configError || !configRows || configRows.length !== 1) {
    console.error(
      '[webhook:calls] no unique whatsapp_config for phone_number_id:',
      phoneNumberId,
      configError
    )
    return
  }

  const { account_id: accountId, user_id: configOwnerUserId } = configRows[0]

  for (let i = 0; i < value.calls.length; i++) {
    const call = value.calls[i]
    const contactPayload = value.contacts?.[i] ?? value.contacts?.[0]
    await processCallEvent(call, contactPayload, accountId, configOwnerUserId, phoneNumberId, db)
  }
}
