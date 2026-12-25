import { OWNER_ALERT_EVENTS, isOwnerAlertEvent, parseOwnerPhone, type OwnerAlertEvent } from './alerts'

export interface RecipientInput {
  name: string
  phone: string
  events: OwnerAlertEvent[]
  enabled: boolean
}

export type RecipientInputError = 'invalid' | 'phone' | 'events' | 'name'

export type ParsedRecipient = { ok: true; value: RecipientInput } | { ok: false; error: RecipientInputError }

/**
 * Validate one owner alert number from Settings. With `partial`, fields that
 * are left out keep their stored value (an edit that only switches it off).
 */
export function parseRecipientInput(raw: unknown, partial = false): { ok: true; value: Partial<RecipientInput> } | { ok: false; error: RecipientInputError } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'invalid' }
  const body = raw as Record<string, unknown>
  const out: Partial<RecipientInput> = {}

  if (body.name !== undefined || !partial) {
    const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : body.name == null ? '' : null
    if (name === null || name.length > 60) return { ok: false, error: 'name' }
    out.name = name
  }
  if (body.phone !== undefined || !partial) {
    const phone = parseOwnerPhone(body.phone)
    if (!phone) return { ok: false, error: 'phone' }
    out.phone = phone
  }
  if (body.events !== undefined || !partial) {
    const events = body.events === undefined ? [...OWNER_ALERT_EVENTS] : body.events
    if (!Array.isArray(events) || !events.every(isOwnerAlertEvent)) return { ok: false, error: 'events' }
    // Keep the canonical order and drop repeats.
    out.events = OWNER_ALERT_EVENTS.filter((e) => (events as string[]).includes(e))
  }
  if (body.enabled !== undefined || !partial) {
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return { ok: false, error: 'invalid' }
    out.enabled = body.enabled === undefined ? true : (body.enabled as boolean)
  }
  if (partial && Object.keys(out).length === 0) return { ok: false, error: 'invalid' }
  return { ok: true, value: out }
}

export function parseNewRecipient(raw: unknown): ParsedRecipient {
  const r = parseRecipientInput(raw, false)
  return r.ok ? { ok: true, value: r.value as RecipientInput } : r
}
