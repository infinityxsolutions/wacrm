import type { SupabaseClient } from '@supabase/supabase-js'

// ============================================================
// Per-account call-back settings. Off by default: nothing is ever called until the
// owner switches it on, and switching it off stops every pending call at once
// because the runner re-reads the settings before each step.
// ============================================================

export const CALLBACK_SOURCES = ['facebook_lead_ad', 'website', 'google_lead_form', 'instagram', 'flow_qualified', 'whatsapp_ctwa'] as const
export type CallbackSource = (typeof CALLBACK_SOURCES)[number]

export interface CallbackSettings {
  enabled: boolean
  timezone: string
  hoursStartMin: number
  hoursEndMin: number
  delayMinutes: number
  maxAttempts: number
  retryAfterMinutes: number
  noticeTemplate: string
  noticeLanguage: string
  sources: CallbackSource[]
  businessName: string
  /** Tags the AI may put on a contact after a call (menu names only; ids are re-checked). */
  allowTagIds: string[]
  /** Pipeline stages the AI may move the contact's open deal to. */
  allowStageIds: string[]
}

export const DEFAULT_CALLBACK_SETTINGS: CallbackSettings = {
  enabled: false,
  timezone: 'Asia/Kolkata',
  hoursStartMin: 9 * 60,
  hoursEndMin: 20 * 60,
  delayMinutes: 5,
  maxAttempts: 2,
  retryAfterMinutes: 180,
  noticeTemplate: 'callback_notice',
  noticeLanguage: 'en',
  sources: [...CALLBACK_SOURCES],
  businessName: '',
  allowTagIds: [],
  allowStageIds: [],
}

export const CALLBACK_COLUMNS =
  'enabled, timezone, hours_start_min, hours_end_min, delay_minutes, max_attempts, retry_after_minutes, notice_template, notice_language, sources, business_name, allow_tag_ids, allow_stage_ids'

export interface CallbackSettingsRow {
  enabled: boolean
  timezone: string
  hours_start_min: number
  hours_end_min: number
  delay_minutes: number
  max_attempts: number
  retry_after_minutes: number
  notice_template: string
  notice_language: string
  sources: string[] | null
  business_name: string
  allow_tag_ids: string[] | null
  allow_stage_ids: string[] | null
}

export function toCallbackSettings(row: CallbackSettingsRow | null): CallbackSettings {
  if (!row) return DEFAULT_CALLBACK_SETTINGS
  const known = new Set<string>(CALLBACK_SOURCES)
  return {
    enabled: row.enabled === true,
    timezone: row.timezone,
    hoursStartMin: Number(row.hours_start_min),
    hoursEndMin: Number(row.hours_end_min),
    delayMinutes: Number(row.delay_minutes),
    maxAttempts: Number(row.max_attempts),
    retryAfterMinutes: Number(row.retry_after_minutes),
    noticeTemplate: row.notice_template,
    noticeLanguage: row.notice_language,
    sources: (row.sources ?? []).filter((s): s is CallbackSource => known.has(s)),
    businessName: row.business_name ?? '',
    allowTagIds: row.allow_tag_ids ?? [],
    allowStageIds: row.allow_stage_ids ?? [],
  }
}

export function toCallbackRow(s: CallbackSettings) {
  return {
    enabled: s.enabled,
    timezone: s.timezone,
    hours_start_min: s.hoursStartMin,
    hours_end_min: s.hoursEndMin,
    delay_minutes: s.delayMinutes,
    max_attempts: s.maxAttempts,
    retry_after_minutes: s.retryAfterMinutes,
    notice_template: s.noticeTemplate,
    notice_language: s.noticeLanguage,
    sources: s.sources,
    business_name: s.businessName,
    allow_tag_ids: s.allowTagIds,
    allow_stage_ids: s.allowStageIds,
  }
}

export async function loadCallbackSettings(db: SupabaseClient, accountId: string): Promise<CallbackSettings> {
  const { data } = await db.from('callback_settings').select(CALLBACK_COLUMNS).eq('account_id', accountId).maybeSingle()
  return toCallbackSettings((data as CallbackSettingsRow | null) ?? null)
}
