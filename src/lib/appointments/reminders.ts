import type { SupabaseClient } from '@supabase/supabase-js'
import { formatSlot } from './slots'
import { loadAppointmentSettings } from './store'
import type { AppointmentSettings } from './slots'

// ============================================================
// Appointment reminders. A reminder goes out once, a set number of hours before
// the booking, on WhatsApp. Inside the customer's 24-hour service window it is a
// plain message; outside it Meta requires an approved template, so the owner's
// `appointment_reminder` template (from the Autopilot pack) is used, and if the
// account has no approved one the reminder is skipped rather than failing every run.
// The sender is injected so this module never touches Meta directly.
// ============================================================

export const REMINDER_TEMPLATE = 'appointment_reminder'
const HOUR = 3_600_000
/** The longest reminder lead the settings allow; bounds the scan. */
const MAX_LEAD_HOURS = 72

export interface ReminderMessage {
  accountId: string
  conversationId: string
  firstName: string
  service: string
  when: string
  /** True when a plain message is allowed; false when a template is required. */
  withinWindow: boolean
}

export interface ReminderSummary {
  checked: number
  sent: number
  skipped: number
  failed: number
}

interface DueRow {
  id: string
  account_id: string
  contact_id: string
  service: string
  starts_at: string
}

export async function sendDueReminders(deps: {
  db: SupabaseClient
  send: (m: ReminderMessage) => Promise<boolean>
  now?: Date
}): Promise<ReminderSummary> {
  const { db } = deps
  const now = deps.now ?? new Date()
  const summary: ReminderSummary = { checked: 0, sent: 0, skipped: 0, failed: 0 }

  const { data, error } = await db
    .from('appointments')
    .select('id, account_id, contact_id, service, starts_at')
    .in('status', ['booked', 'confirmed'])
    .is('reminder_sent_at', null)
    .gt('starts_at', now.toISOString())
    .lte('starts_at', new Date(now.getTime() + MAX_LEAD_HOURS * HOUR).toISOString())
    .order('starts_at', { ascending: true })
    .limit(200)
  if (error || !data) return summary

  const settingsCache = new Map<string, AppointmentSettings>()
  const templateCache = new Map<string, boolean>()

  for (const row of data as DueRow[]) {
    summary.checked += 1
    let settings = settingsCache.get(row.account_id)
    if (!settings) {
      settings = await loadAppointmentSettings(db, row.account_id)
      settingsCache.set(row.account_id, settings)
    }
    const startsAt = new Date(row.starts_at)
    if (!settings.remindersEnabled || startsAt.getTime() - now.getTime() > settings.reminderHoursBefore * HOUR) {
      summary.skipped += 1
      continue
    }

    const { data: convo } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', row.account_id)
      .eq('contact_id', row.contact_id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const conversationId = (convo as { id?: string } | null)?.id
    if (!conversationId) {
      summary.skipped += 1
      continue
    }

    const { data: inbound } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const lastInbound = (inbound as { created_at?: string } | null)?.created_at
    const withinWindow = !!lastInbound && now.getTime() - new Date(lastInbound).getTime() <= 24 * HOUR

    if (!withinWindow) {
      let hasTemplate = templateCache.get(row.account_id)
      if (hasTemplate === undefined) {
        const { data: tmpl } = await db
          .from('message_templates')
          .select('id')
          .eq('account_id', row.account_id)
          .eq('name', REMINDER_TEMPLATE)
          .eq('status', 'APPROVED')
          .limit(1)
          .maybeSingle()
        hasTemplate = !!tmpl
        templateCache.set(row.account_id, hasTemplate)
      }
      if (!hasTemplate) {
        summary.skipped += 1
        continue
      }
    }

    const { data: contact } = await db.from('contacts').select('name').eq('id', row.contact_id).maybeSingle()
    const firstName = ((contact as { name?: string } | null)?.name ?? '').trim().split(/\s+/)[0] || 'there'

    let ok = false
    try {
      ok = await deps.send({
        accountId: row.account_id,
        conversationId,
        firstName,
        service: row.service.trim() || 'appointment',
        when: formatSlot(startsAt, settings.timezone),
        withinWindow,
      })
    } catch (err) {
      console.error('[appointments] reminder send failed:', row.id, err instanceof Error ? err.message : err)
    }
    if (!ok) {
      summary.failed += 1
      continue
    }
    await db.from('appointments').update({ reminder_sent_at: now.toISOString() }).eq('id', row.id)
    summary.sent += 1
  }
  return summary
}

/** The plain-text version of the reminder, used inside the 24-hour window. */
export function reminderText(m: Pick<ReminderMessage, 'firstName' | 'service' | 'when'>): string {
  return `Hi ${m.firstName}, a reminder of your ${m.service} appointment on ${m.when}. See you soon! Reply here if you need to change the time.`
}
