// ============================================================
// Owner alerts on WhatsApp — the sender.
//
// `notifyOwners` sends one alert to every number the business listed in
// Settings > Owner alerts that wants that kind of alert. It goes from the
// business's own WhatsApp number, with the approved utility template for
// the event (see ./alerts.ts). Each send is logged in owner_alert_log; the
// unique (recipient_id, dedupe_key) index means a retried webhook or a
// second code path never sends the same alert twice.
//
// Best-effort and never throws: callers run it inside the webhook's
// `after()` block or next to a booking, where a failed alert must not
// affect the lead, the reply to Meta, or the booking itself.
//
// Not behind the AI pause switch on purpose: these messages go to the
// business's own people, not to customers, and owners need them most when
// the AI is paused.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { decrypt } from '@/lib/whatsapp/encryption'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import { resolveTemplateRow } from '@/lib/whatsapp/template-body'
import type { MessageTemplate } from '@/types'
import {
  OWNER_ALERT_LANGUAGE,
  OWNER_ALERT_TEMPLATES,
  DAILY_REPORT_TEMPLATE,
  alertContactId,
  buildAlertParams,
  buildReportParams,
  dedupeKey,
  type OwnerAlert,
  type OwnerAlertEvent,
} from './alerts'

export interface OwnerAlertDeps {
  db: SupabaseClient
  /** Injectable for tests; defaults to the real Meta send. */
  send?: typeof sendTemplateMessage
  /** Injectable for tests; defaults to the real decryption of the stored token. */
  decryptToken?: (stored: string) => string
}

interface RecipientRow {
  id: string
  name: string | null
  phone: string
  events: string[] | null
}

export interface NotifyOptions {
  /** Send to this one number only, whatever alerts it picked (the Send test button). */
  onlyRecipientId?: string
  /** Log under this event instead of the alert's own (the Send test button logs 'test'). */
  logEvent?: OwnerAlertEvent | 'test'
  /** Overrides the dedupe key (the Send test button makes every press unique). */
  dedupeKeyOverride?: string
  /** Fills the lead's name and number without a contact row (the Send test button). */
  contextOverride?: { contactName: string; contactPhone: string }
}

export interface NotifyResult {
  sent: number
  failed: number
  skipped: number
  /** Why nothing could be sent at all, when that is the case. */
  reason?: 'no_recipients' | 'whatsapp_not_configured' | 'template_not_approved'
}

const EMPTY: NotifyResult = { sent: 0, failed: 0, skipped: 0 }

/** Convenience wrapper for call sites: real deps, result ignored, never throws. */
export async function notifyOwners(db: SupabaseClient, accountId: string, alert: OwnerAlert): Promise<void> {
  await sendOwnerAlert({ db }, accountId, alert)
}

export async function sendOwnerAlert(
  deps: OwnerAlertDeps,
  accountId: string,
  alert: OwnerAlert,
  options: NotifyOptions = {},
): Promise<NotifyResult> {
  try {
    return await sendOwnerAlertInner(deps, accountId, alert, options)
  } catch (err) {
    console.error('[owner-alerts] could not send:', err instanceof Error ? err.message : err)
    return { ...EMPTY, failed: 1 }
  }
}

async function sendOwnerAlertInner(
  deps: OwnerAlertDeps,
  accountId: string,
  alert: OwnerAlert,
  options: NotifyOptions,
): Promise<NotifyResult> {
  const { db } = deps
  const send = deps.send ?? sendTemplateMessage
  const decryptToken = deps.decryptToken ?? decrypt

  // 1. Who gets it.
  let query = db
    .from('owner_alert_recipients')
    .select('id, name, phone, events')
    .eq('account_id', accountId)
    .eq('enabled', true)
  if (options.onlyRecipientId) query = query.eq('id', options.onlyRecipientId)
  const { data: rows, error: recipientsError } = await query
  if (recipientsError) throw recipientsError
  const recipients = ((rows ?? []) as RecipientRow[]).filter(
    (r) => options.onlyRecipientId || (r.events ?? []).includes(alert.event),
  )
  if (recipients.length === 0) return { ...EMPTY, reason: 'no_recipients' }

  // 2. The business's own WhatsApp number.
  const { data: config } = await db
    .from('whatsapp_config')
    .select('phone_number_id, access_token')
    .eq('account_id', accountId)
    .maybeSingle()
  const cfg = config as { phone_number_id?: string | null; access_token?: string | null } | null
  if (!cfg?.phone_number_id || !cfg.access_token) return { ...EMPTY, reason: 'whatsapp_not_configured' }

  // 3. The approved template for this kind of alert.
  const isApproved = (row: MessageTemplate | null) => !!row && (row.status ?? '').toUpperCase() === 'APPROVED'
  let templateName = OWNER_ALERT_TEMPLATES[alert.event]
  let template: MessageTemplate | null = null
  let asReport = false
  if (alert.event === 'daily_summary' && alert.report) {
    const report = (await resolveTemplateRow(db, accountId, DAILY_REPORT_TEMPLATE, OWNER_ALERT_LANGUAGE)).row as MessageTemplate | null
    if (isApproved(report)) {
      templateName = DAILY_REPORT_TEMPLATE
      template = report
      asReport = true
    }
  }
  if (!template) template = (await resolveTemplateRow(db, accountId, templateName, OWNER_ALERT_LANGUAGE)).row as MessageTemplate | null
  const approved = isApproved(template)

  // 4. What the template says.
  const contactId = alertContactId(alert)
  const [businessName, contact, conversationId] = await Promise.all([
    loadBusinessName(db, accountId),
    options.contextOverride
      ? Promise.resolve({ name: options.contextOverride.contactName, phone: options.contextOverride.contactPhone })
      : contactId
        ? loadContact(db, contactId)
        : Promise.resolve(alert.event === 'new_lead' && alert.leadName ? { name: alert.leadName, phone: null } : null),
    contactId ? resolveConversationId(db, accountId, contactId, alert) : Promise.resolve(null),
  ])
  const params = (asReport ? buildReportParams(alert, businessName) : null) ?? buildAlertParams(
    alert,
    { businessName, contactName: contact?.name ?? null, contactPhone: contact?.phone ?? null },
    conversationId,
  )
  // The URL button's position: quick-reply buttons come first on the lead alerts.
  const urlButtonIndex = template?.buttons?.findIndex((b) => b.type === 'URL' && /\{\{1\}\}/.test(b.url)) ?? -1

  const key = options.dedupeKeyOverride ?? dedupeKey(alert)
  const logEvent = options.logEvent ?? alert.event
  const result: NotifyResult = { ...EMPTY }
  if (!approved) result.reason = 'template_not_approved'

  let accessToken: string | null = null
  for (const recipient of recipients) {
    // Claim the (number, alert) pair first; a duplicate means it already went out.
    const { data: claimed, error: claimError } = await db
      .from('owner_alert_log')
      .insert({
        account_id: accountId,
        recipient_id: recipient.id,
        event: logEvent,
        dedupe_key: key,
        contact_id: contactId,
        status: approved ? 'sending' : 'skipped',
        detail: approved ? '' : `Template ${templateName} is not approved for this WhatsApp number yet`,
      })
      .select('id')
      .single()
    if (claimError || !claimed) {
      // 23505 = already sent (or skipped) for this number; anything else is logged and skipped.
      if ((claimError as { code?: string } | null)?.code !== '23505') {
        console.error('[owner-alerts] could not log the alert:', claimError?.message ?? 'no row')
      }
      result.skipped += 1
      continue
    }
    const logId = (claimed as { id: string }).id
    if (!approved) {
      result.skipped += 1
      continue
    }

    try {
      accessToken ??= decryptToken(cfg.access_token)
      const sent = await send({
        phoneNumberId: cfg.phone_number_id,
        accessToken,
        to: recipient.phone,
        templateName,
        language: template!.language || (template?.language ?? OWNER_ALERT_LANGUAGE),
        template: template!,
        messageParams: {
          body: params.body,
          // Meta refuses an empty button value; an unknown chat opens the inbox list.
          ...(urlButtonIndex >= 0 ? { buttonParams: { [urlButtonIndex]: params.button || 'none' } } : {}),
        },
      })
      await db.from('owner_alert_log').update({ status: 'sent', wa_message_id: sent.messageId ?? null }).eq('id', logId)
      result.sent += 1
    } catch (err) {
      const detail = (err instanceof Error ? err.message : String(err)).slice(0, 300)
      await db.from('owner_alert_log').update({ status: 'failed', detail }).eq('id', logId)
      result.failed += 1
    }
  }
  return result
}

async function loadBusinessName(db: SupabaseClient, accountId: string): Promise<string> {
  const { data } = await db.from('accounts').select('name').eq('id', accountId).maybeSingle()
  return ((data as { name?: string | null } | null)?.name ?? '').trim() || 'your business'
}

async function loadContact(db: SupabaseClient, contactId: string): Promise<{ name: string | null; phone: string | null } | null> {
  const { data } = await db.from('contacts').select('name, phone').eq('id', contactId).maybeSingle()
  return (data as { name: string | null; phone: string | null } | null) ?? null
}

/** The chat the button opens: the one the caller knows, else the contact's latest. */
async function resolveConversationId(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  alert: OwnerAlert,
): Promise<string | null> {
  if (alert.event !== 'daily_summary' && alert.conversationId) return alert.conversationId
  const { data } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', accountId)
    .eq('contact_id', contactId)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle()
  return (data as { id?: string } | null)?.id ?? null
}
