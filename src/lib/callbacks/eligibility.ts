import { nextWindowOpen, isWithinCallingHours } from './hours'
import type { CallbackSettings } from './settings'

// ============================================================
// May this lead be called right now? Pure, so every rule is tested in isolation.
// Order matters: the cheapest and most final reasons come first, and calling
// hours come last because they only delay a call, they never cancel it.
// ============================================================

export type SkipReason = 'off' | 'source_off' | 'no_phone' | 'do_not_call' | 'max_attempts' | 'outside_hours'

export interface EligibilityInput {
  settings: CallbackSettings
  source: string
  contact: {
    phone: string | null
    /** The person said "don't call me" (call_opt_out). */
    callOptOut: boolean
    /** The person opted out of messages (nurture opt-out, e.g. replied STOP). */
    messagingOptedOut: boolean
  }
  /** The attempt about to be made: 1 for the first call, 2 for the retry. */
  attemptNo: number
  now: Date
}

export type Eligibility = { ok: true } | { ok: false; reason: SkipReason; retryAt?: Date }

export function checkEligibility(i: EligibilityInput): Eligibility {
  const s = i.settings
  if (!s.enabled) return { ok: false, reason: 'off' }
  if (!(s.sources as string[]).includes(i.source)) return { ok: false, reason: 'source_off' }
  if (!i.contact.phone) return { ok: false, reason: 'no_phone' }
  if (i.contact.callOptOut || i.contact.messagingOptedOut) return { ok: false, reason: 'do_not_call' }
  if (i.attemptNo > s.maxAttempts) return { ok: false, reason: 'max_attempts' }
  if (!isWithinCallingHours(i.now, s.timezone, s.hoursStartMin, s.hoursEndMin)) {
    const next = nextWindowOpen(i.now, s.timezone, s.hoursStartMin, s.hoursEndMin)
    return { ok: false, reason: 'outside_hours', retryAt: next ?? new Date(i.now.getTime() + 60 * 60_000) }
  }
  return { ok: true }
}

const REASON_TEXT: Record<SkipReason, string> = {
  off: 'Calling is switched off',
  source_off: 'Calls are not enabled for this lead source',
  no_phone: 'No phone number',
  do_not_call: 'The person asked not to be contacted',
  max_attempts: 'Maximum call attempts reached',
  outside_hours: 'Outside calling hours',
}

export function describeSkip(reason: SkipReason): string {
  return REASON_TEXT[reason]
}
