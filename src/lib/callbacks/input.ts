import { isValidTimeZone } from './hours'
import { MAX_MENU_ITEMS } from '@/lib/agent/menu'
import { CALLBACK_SOURCES, type CallbackSettings, type CallbackSource } from './settings'

export type CallbackSettingsInput = { ok: true; value: CallbackSettings } | { ok: false }

const int = (v: unknown, min: number, max: number): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A list of unique uuids, at most MAX_MENU_ITEMS. Anything else is rejected. */
function uuidList(v: unknown): string[] | null {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > MAX_MENU_ITEMS) return null
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string' || !UUID.test(x)) return null
    const id = x.toLowerCase()
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/** Validates the call-back settings form. Limits mirror the database CHECK constraints. */
export function parseCallbackSettingsInput(input: unknown): CallbackSettingsInput {
  if (typeof input !== 'object' || input === null) return { ok: false }
  const o = input as Record<string, unknown>
  if (typeof o.enabled !== 'boolean') return { ok: false }

  const timezone = typeof o.timezone === 'string' ? o.timezone.trim() : ''
  if (timezone.length < 3 || timezone.length > 60 || !isValidTimeZone(timezone)) return { ok: false }

  const hoursStartMin = int(o.hoursStartMin, 0, 1439)
  const hoursEndMin = int(o.hoursEndMin, 1, 1440)
  if (hoursStartMin === null || hoursEndMin === null || hoursStartMin >= hoursEndMin) return { ok: false }

  const delayMinutes = int(o.delayMinutes, 1, 120)
  const maxAttempts = int(o.maxAttempts, 1, 3)
  const retryAfterMinutes = int(o.retryAfterMinutes, 30, 1440)
  if (delayMinutes === null || maxAttempts === null || retryAfterMinutes === null) return { ok: false }

  const noticeTemplate = typeof o.noticeTemplate === 'string' ? o.noticeTemplate.trim() : ''
  if (!/^[a-z0-9_]{1,60}$/.test(noticeTemplate)) return { ok: false }
  const noticeLanguage = typeof o.noticeLanguage === 'string' ? o.noticeLanguage.trim() : ''
  if (!/^[A-Za-z]{2,3}([_-][A-Za-z]{2,4})?$/.test(noticeLanguage) || noticeLanguage.length > 10) return { ok: false }

  if (!Array.isArray(o.sources)) return { ok: false }
  const known = new Set<string>(CALLBACK_SOURCES)
  const sources: CallbackSource[] = []
  for (const s of o.sources) {
    if (typeof s !== 'string' || !known.has(s)) return { ok: false }
    if (!sources.includes(s as CallbackSource)) sources.push(s as CallbackSource)
  }

  const businessName = typeof o.businessName === 'string' ? o.businessName.trim() : ''
  if (businessName.length > 60 || /[\r\n<>]/.test(businessName)) return { ok: false }

  const allowTagIds = uuidList(o.allowTagIds)
  const allowStageIds = uuidList(o.allowStageIds)
  if (allowTagIds === null || allowStageIds === null) return { ok: false }

  return {
    ok: true,
    value: {
      enabled: o.enabled,
      timezone,
      hoursStartMin,
      hoursEndMin,
      delayMinutes,
      maxAttempts,
      retryAfterMinutes,
      noticeTemplate,
      noticeLanguage,
      sources,
      businessName,
      allowTagIds,
      allowStageIds,
    },
  }
}
