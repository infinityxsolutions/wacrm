// ============================================================
// Owner alerts on WhatsApp — pure rules, no I/O.
//
// The people who run a business get a WhatsApp message on their own phone
// for each new lead, each lead who needs a person, each booking, and one
// summary in the evening. This file holds what can be decided without a
// database: the event names, which approved template carries each one, how
// a template's variables are filled, the dedupe key that makes each alert
// go out once, and when the evening summary is due.
//
// Sending lives in ./send.ts and the evening summary in ./summary.ts.
// ============================================================

import type { TemplatePayload } from '@/lib/whatsapp/template-validators'

export const OWNER_ALERT_EVENTS = ['new_lead', 'needs_reply', 'booking', 'daily_summary'] as const
export type OwnerAlertEvent = (typeof OWNER_ALERT_EVENTS)[number]

/** The approved utility template that carries each alert. */
export const OWNER_ALERT_TEMPLATES: Readonly<Record<OwnerAlertEvent, string>> = {
  new_lead: 'owner_new_lead',
  needs_reply: 'owner_lead_attention',
  booking: 'owner_new_booking',
  daily_summary: 'owner_daily_summary',
}

/**
 * The evening report with ad spend. Used in place of owner_daily_summary once Meta
 * has approved it, so the summary keeps going out while it waits for approval.
 */
export const DAILY_REPORT_TEMPLATE = 'owner_daily_report'

/** Templates are submitted and looked up in this language. */
export const OWNER_ALERT_LANGUAGE = 'en'

/** At most this many numbers per business (the database enforces it too). */
export const MAX_OWNER_ALERT_RECIPIENTS = 5

/** A lead who writes again after this many hours of silence needs a person. */
export const QUIET_LEAD_HOURS = 12

/** The evening summary goes out at or after this local hour. */
export const SUMMARY_HOUR = 21

/** Fallback when the business has no appointment time zone saved. */
export const DEFAULT_TIMEZONE = 'Asia/Kolkata'

export function isOwnerAlertEvent(value: unknown): value is OwnerAlertEvent {
  return typeof value === 'string' && (OWNER_ALERT_EVENTS as readonly string[]).includes(value)
}

/** Where a new lead came from, as the `source` strings used across the app. */
const SOURCE_LABELS: Readonly<Record<string, string>> = {
  messenger: 'Facebook Messenger',
  whatsapp_ad: 'WhatsApp ad',
  whatsapp: 'WhatsApp',
  flow_qualified: 'WhatsApp',
  facebook_lead_ad: 'Facebook lead form',
  website: 'website form',
  google_lead_form: 'Google lead form',
  instagram: 'Instagram',
}

export function sourceLabel(source: string | null | undefined): string {
  if (!source) return 'WhatsApp'
  return SOURCE_LABELS[source] ?? source.replace(/_/g, ' ')
}

export type NeedsReplyReason = 'handoff' | 'returned'

const REASON_TEXT: Readonly<Record<NeedsReplyReason, string>> = {
  handoff: 'the AI assistant handed the chat to your team',
  returned: 'they wrote again after a quiet spell',
}

/**
 * Make a value safe for a template variable. Meta refuses a variable that
 * holds a line break, a tab or more than four spaces in a row, and an empty
 * one, so whitespace is folded to single spaces, long text is cut, and an
 * empty value becomes a dash.
 */
export function cleanParam(value: unknown, max = 80): string {
  const text = typeof value === 'string' ? value : value == null ? '' : String(value)
  const folded = text.replace(/\s+/g, ' ').trim()
  if (!folded) return '-'
  if (folded.length <= max) return folded
  return `${folded.slice(0, Math.max(1, max - 1)).trimEnd()}…`
}

/** A stored digits-only number shown as +digits, which WhatsApp makes tappable. */
export function displayPhone(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '')
  return digits ? `+${digits}` : 'not shared yet'
}

// ------------------------------------------------------------
// Alerts
// ------------------------------------------------------------

export type OwnerAlert =
  | {
      event: 'new_lead'
      /** Empty for a chat that has no CRM contact yet (an Instagram or Messenger chat without a number). */
      contactId: string
      conversationId?: string | null
      source: string
      /** The ad title, the treatment from a form, or the lead's first words. */
      askedAbout?: string | null
      /** Shown when there is no contact yet, e.g. an Instagram @username. */
      leadName?: string | null
      /** Dedupe key for a lead with no contact yet, e.g. messenger:<conversation id>. */
      refKey?: string | null
    }
  | {
      event: 'needs_reply'
      contactId: string
      conversationId?: string | null
      reason: NeedsReplyReason
      lastMessage?: string | null
      /** Makes the alert unique: the handoff's day, or the message before the quiet spell. */
      occurrence: string
    }
  | {
      event: 'booking'
      contactId: string
      conversationId?: string | null
      appointmentId: string
      service: string
      startsAt: Date
      timezone: string
    }
  | {
      event: 'daily_summary'
      /** Local date of the summary, YYYY-MM-DD. */
      localDate: string
      newLeads: number
      replied: number
      booked: number
      waiting: number
      newLeadNames: string[]
      /** Variables of owner_daily_report after the business name and the date. */
      report?: string[]
    }

/** The key that makes one alert go out once per number, even when Meta retries a webhook. */
export function dedupeKey(alert: OwnerAlert): string {
  switch (alert.event) {
    case 'new_lead':
      return `new_lead:${alert.contactId || alert.refKey || 'unknown'}`
    case 'needs_reply':
      return `needs_reply:${alert.reason}:${alert.contactId}:${alert.occurrence}`.slice(0, 200)
    case 'booking':
      return `booking:${alert.appointmentId}`
    case 'daily_summary':
      return `daily_summary:${alert.localDate}`
  }
}

export function alertContactId(alert: OwnerAlert): string | null {
  return alert.event === 'daily_summary' ? null : alert.contactId || null
}

export interface AlertContext {
  businessName: string
  contactName?: string | null
  contactPhone?: string | null
}

export interface AlertParams {
  body: string[]
  /** Value for the URL button's {{1}} (the chat id), when the template has one. */
  button?: string
}

/** Fill the template variables for an alert, in the order the template expects them. */
export function buildAlertParams(alert: OwnerAlert, ctx: AlertContext, conversationId?: string | null): AlertParams {
  const business = cleanParam(ctx.businessName, 40)
  const name = cleanParam(ctx.contactName || 'A new contact', 40)
  const phone = displayPhone(ctx.contactPhone)
  const button = conversationId ? conversationId : undefined
  switch (alert.event) {
    case 'new_lead':
      return {
        body: [business, name, phone, cleanParam(alert.askedAbout || 'not said yet', 80), sourceLabel(alert.source)],
        button,
      }
    case 'needs_reply':
      return {
        body: [business, name, REASON_TEXT[alert.reason], cleanParam(alert.lastMessage, 120), phone],
        button,
      }
    case 'booking': {
      const { day, time } = formatSlotParts(alert.startsAt, alert.timezone)
      return { body: [business, name, phone, cleanParam(alert.service || 'an appointment', 60), day, time], button }
    }
    case 'daily_summary':
      return {
        body: [
          business,
          formatLocalDate(alert.localDate),
          String(alert.newLeads),
          String(alert.replied),
          String(alert.booked),
          String(alert.waiting),
          summarizeNames(alert.newLeadNames, alert.newLeads),
        ],
      }
  }
}

/** "Manira, Laxmi, Nani and 4 more", or "none" on a day with no new leads. */
export function summarizeNames(names: string[], total: number, shown = 5): string {
  const clean = names.map((n) => cleanParam(n, 30)).filter((n) => n !== '-')
  if (total <= 0 || clean.length === 0) return 'none'
  const head = clean.slice(0, shown)
  const rest = Math.max(0, total - head.length)
  return cleanParam(rest > 0 ? `${head.join(', ')} and ${rest} more` : head.join(', '), 200)
}

function formatSlotParts(startsAt: Date, timezone: string): { day: string; time: string } {
  const tz = safeTimezone(timezone)
  const day = new Intl.DateTimeFormat('en-IN', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(startsAt)
  const time = new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(startsAt)
  return { day, time: time.toUpperCase() }
}

/** The variables of owner_daily_report, or null when this alert carries no report. */
export function buildReportParams(alert: OwnerAlert, businessName: string): AlertParams | null {
  if (alert.event !== 'daily_summary' || !alert.report) return null
  return { body: [cleanParam(businessName, 40), formatLocalDate(alert.localDate), ...alert.report.map((v) => cleanParam(v, 40))] }
}

export function formatLocalDate(localDate: string): string {
  const [y, m, d] = localDate.split('-').map(Number)
  if (!y || !m || !d) return localDate
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(Date.UTC(y, m - 1, d)))
}

// ------------------------------------------------------------
// Time
// ------------------------------------------------------------

export function safeTimezone(timezone: string | null | undefined): string {
  if (!timezone) return DEFAULT_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone })
    return timezone
  } catch {
    return DEFAULT_TIMEZONE
  }
}

interface LocalParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

function localParts(now: Date, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTimezone(timezone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute') }
}

/** The local date (YYYY-MM-DD) and the instant the local day began, for a time zone. */
export function localDay(now: Date, timezone: string): { localDate: string; dayStart: Date; hour: number } {
  const p = localParts(now, timezone)
  // How far the zone is ahead of UTC right now, to the minute.
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  const nowToMinute = Math.floor(now.getTime() / 60_000) * 60_000
  const offset = asUtc - nowToMinute
  const dayStart = new Date(Date.UTC(p.year, p.month - 1, p.day) - offset)
  const localDate = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
  return { localDate, dayStart, hour: p.hour }
}

/** True when the evening summary is due for this time zone (at or after SUMMARY_HOUR local time). */
export function summaryDue(now: Date, timezone: string, hour = SUMMARY_HOUR): boolean {
  return localDay(now, timezone).hour >= hour
}

/** True when a lead's previous message is old enough that their new one needs a person. */
export function isQuietLeadReturning(previousAt: string | Date | null | undefined, now: Date, hours = QUIET_LEAD_HOURS): boolean {
  if (!previousAt) return false
  const prev = previousAt instanceof Date ? previousAt : new Date(previousAt)
  if (Number.isNaN(prev.getTime())) return false
  return now.getTime() - prev.getTime() >= hours * 3_600_000
}

// ------------------------------------------------------------
// Phone numbers entered in Settings
// ------------------------------------------------------------

/**
 * Parse a number typed in Settings into the digits-only form Meta wants.
 * The country code is required ("+91 98765 43210"); a bare 10-digit Indian
 * mobile number is accepted as +91 because that is how owners type it.
 */
export function parseOwnerPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const compact = raw.trim().replace(/[\s().-]/g, '')
  if (!compact) return null
  let digits: string
  if (compact.startsWith('+')) digits = compact.slice(1)
  else if (compact.startsWith('00')) digits = compact.slice(2)
  else if (/^[6-9]\d{9}$/.test(compact)) digits = `91${compact}`
  else return null
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null
}

// ------------------------------------------------------------
// Owner replies on an alert
// ------------------------------------------------------------

export type OwnerOutcome = 'booked' | 'call_back' | 'not_interested'

/** The quick-reply buttons on the lead alerts, in the order they appear. */
export const OWNER_REPLY_BUTTONS: readonly { label: string; outcome: OwnerOutcome }[] = [
  { label: 'Booked', outcome: 'booked' },
  { label: 'Call back', outcome: 'call_back' },
  { label: 'Not interested', outcome: 'not_interested' },
]

/** Which outcome a tapped button means. Meta sends the label (or a payload mirroring it). */
export function parseOwnerOutcome(value: string | null | undefined): OwnerOutcome | null {
  const v = (value ?? '').trim().toLowerCase()
  if (!v) return null
  return OWNER_REPLY_BUTTONS.find((b) => b.label.toLowerCase() === v || b.outcome === v)?.outcome ?? null
}

const OUTCOME_TEXT: Readonly<Record<OwnerOutcome, string>> = {
  booked: 'booked',
  call_back: 'wants a call back',
  not_interested: 'not interested',
}

export function outcomeText(outcome: OwnerOutcome): string {
  return OUTCOME_TEXT[outcome]
}

/** How long after an alert a reply without a quote still counts as about that lead. */
export const UNQUOTED_REPLY_MINUTES = 30

/** The note saved on the lead for what an owner sent back. */
export function ownerNoteText(args: {
  ownerName: string | null | undefined
  kind: 'button' | 'text' | 'voice' | 'other'
  outcome?: OwnerOutcome | null
  body?: string | null
}): string {
  const who = (args.ownerName ?? '').trim() || 'the owner'
  switch (args.kind) {
    case 'button':
      return `Owner feedback from ${who} on WhatsApp: ${args.outcome ? outcomeText(args.outcome) : (args.body ?? '').trim()}.`
    case 'text':
      return `Owner note from ${who} on WhatsApp: ${(args.body ?? '').trim()}`.slice(0, 4000)
    case 'voice':
      return (args.body ?? '').trim()
        ? `Owner voice note from ${who} on WhatsApp (transcribed): ${(args.body ?? '').trim()}`.slice(0, 4000)
        : `Owner sent a voice note on WhatsApp from ${who}. It could not be transcribed; listen to it on WhatsApp.`
    case 'other':
      return `Owner sent a ${args.body || 'message'} on WhatsApp from ${who} about this lead.`
  }
}

// ------------------------------------------------------------
// Template definitions (submitted only when an admin presses the button)
// ------------------------------------------------------------

/**
 * The four owner alert templates, ready for /api/whatsapp/templates/submit.
 * Utility category: factual, no offer or promotion, so Meta keeps them out
 * of the marketing price. The chat button opens the conversation in the CRM.
 */
export function ownerAlertTemplatePayloads(siteUrl: string): TemplatePayload[] {
  const base = siteUrl.replace(/\/+$/, '')
  const chatButton = {
    type: 'URL' as const,
    text: 'Open in GrowthXAi',
    url: `${base}/inbox?c={{1}}`,
    example: `${base}/inbox?c=3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90`,
  }
  const replyButtons = OWNER_REPLY_BUTTONS.map((b) => ({ type: 'QUICK_REPLY' as const, text: b.label }))
  return [
    {
      name: OWNER_ALERT_TEMPLATES.new_lead,
      category: 'Utility',
      language: OWNER_ALERT_LANGUAGE,
      body_text:
        'New lead for {{1}}: {{2}}, phone {{3}}. They asked about {{4}} (source: {{5}}). The AI assistant has replied and is following up. Tap a button or reply to this message to add a note on this lead.',
      buttons: [...replyButtons, chatButton],
      sample_values: { body: ['Dentix', 'Fatima', '+919876543210', 'Invisalign', 'WhatsApp ad'] },
    },
    {
      name: OWNER_ALERT_TEMPLATES.needs_reply,
      category: 'Utility',
      language: OWNER_ALERT_LANGUAGE,
      body_text:
        'Reply needed at {{1}}: {{2}} is waiting for your team. Reason: {{3}}. Last message: {{4}}. Phone {{5}}. Please reply or call them today. Tap a button or reply to this message to add a note on this lead.',
      buttons: [...replyButtons, chatButton],
      sample_values: {
        body: ['Dentix', 'Laxmi', 'the AI assistant handed the chat to your team', 'Is it painful?', '+919876543210'],
      },
    },
    {
      name: OWNER_ALERT_TEMPLATES.booking,
      category: 'Utility',
      language: OWNER_ALERT_LANGUAGE,
      body_text:
        'New appointment at {{1}}: {{2}} (phone {{3}}) booked {{4}} on {{5}} at {{6}}. It is provisional until your team confirms it by phone. Reply to this message to add a note on this lead.',
      buttons: [chatButton],
      sample_values: { body: ['Dentix', 'Fatima', '+919876543210', 'Invisalign assessment', 'Sat, 26 Dec', '11:00 AM'] },
    },
    {
      name: OWNER_ALERT_TEMPLATES.daily_summary,
      category: 'Utility',
      language: OWNER_ALERT_LANGUAGE,
      body_text:
        "Today's leads for {{1}} on {{2}}: {{3}} new, {{4}} replied, {{5}} booked, and {{6}} still waiting for a reply. New today: {{7}}. Open GrowthXAi to follow up.",
      buttons: [{ type: 'URL', text: 'Open leads', url: `${base}/inbox` }],
      sample_values: { body: ['Dentix', '25 Dec', '7', '3', '1', '4', 'Manira, Laxmi, Nani and 4 more'] },
    },
    {
      name: DAILY_REPORT_TEMPLATE,
      category: 'Utility',
      language: OWNER_ALERT_LANGUAGE,
      body_text: [
        'Daily report for {{1}}, {{2}}.',
        '',
        '*Today*',
        'Amount spent: {{3}}',
        'New leads: {{4}}',
        'Messages received: {{5}}',
        'Cost per lead: {{6}}',
        'Visits booked: {{7}}',
        '',
        '*Total since {{8}}*',
        'Amount spent: {{9}}',
        'Leads: {{10}}',
        'Messages received: {{11}}',
        'Cost per lead: {{12}}',
        '',
        'Chats that need a person now: {{13}}. Open GrowthXAi to reply to them.',
      ].join('\n'),
      buttons: [{ type: 'URL', text: 'Open messages', url: `${base}/messages` }],
      sample_values: {
        body: ['Dentix', '1 Jan', '₹1,250', '14', '61', '₹89', '2', '22 Dec', '₹9,800', '189', '540', '₹52', '6'],
      },
    },
  ]
}
